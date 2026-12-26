package com.justenough.gallery.ocr;

import ai.onnxruntime.*;
import org.opencv.core.*;
import org.opencv.imgproc.Imgproc;
import java.nio.*;
import java.util.*;
import java.util.concurrent.CancellationException;
import static com.justenough.gallery.ocr.Detection.Mats;

/** 每张图独立的同步推理任务。所有 OpenCV/ORT 操作均在单一后台队列上执行。 */
public final class Paddle implements AutoCloseable {
    public interface Image {
        int width();
        int height();
        /** 从已按 EXIF 旋转的原图裁剪并缩放，返回 BGR 矩阵，由调用者释放。 */
        Mat render(int x, int y, int w, int h, int width, int height);
    }

    public interface Progress { void update(String stage, int part, int total); }

    public static final class Word {
        public final String text;
        public final double confidence, x0, y0, x1, y1;
        public final boolean uncertain;

        Word(String text, double score, double x0, double y0, double x1, double y1, boolean uncertain) {
            this.text = text;
            this.confidence = Math.min(100, score * 100);
            this.x0 = x0;
            this.y0 = y0;
            this.x1 = x1;
            this.y1 = y1;
            this.uncertain = uncertain;
        }
    }

    private final PaddleModels models;
    private final OrtSession.RunOptions run = new OrtSession.RunOptions();
    // 同一张图按需增长，任务结束即丢弃。直接绑定输出可避免每批复制数 MB 的 18710 类概率。
    private FloatBuffer inputBuffer, outputBuffer;
    private final float[] row = new float[18710];
    private volatile boolean cancelled;
    private boolean closed;
    public long preprocessNs, detNs, recNs, retryNs, mergeNs;
    public int tiles, boxes;

    public Paddle(PaddleModels models) throws OrtException { this.models = models; }

    public synchronized void cancel() {
        cancelled = true;
        if (!closed) {
            try { run.setTerminate(true); } catch (OrtException ignored) { /* 分片与批次之间仍检查取消 */ }
        }
    }

    private void check() {
        if (cancelled || Thread.currentThread().isInterrupted()) throw new CancellationException();
    }

    @Override public synchronized void close() throws OrtException {
        if (!closed) {
            closed = true;
            inputBuffer = outputBuffer = null;
            Arrays.fill(row, 0);
            run.close();
        }
    }

    static int parts(int length) { return length > 3000 ? (length + 2199) / 2200 : 1; }

    public List<Word> recognize(Image image, Progress progress) throws OrtException {
        check();
        int width = image.width(), height = image.height();
        int length = Math.max(width, height);
        boolean vertical = height >= width;
        int overlap = vertical ? 128 : 320;
        tiles = parts(length);
        List<Word> words = new ArrayList<>();
        for (int i = 0; i < tiles; i++) {
            check();
            progress.update("detect", i + 1, tiles);
            long started = System.nanoTime();
            int start = i * length / tiles, end = (i + 1) * length / tiles;
            int from = Math.max(0, start - overlap), size = Math.min(length, end + overlap) - from;
            int x = vertical ? 0 : from, y = vertical ? from : 0;
            int w = vertical ? width : size, h = vertical ? size : height;
            double scale = Math.min(1, Math.min(3600.0 / Math.max(w, h), Math.sqrt(4_000_000.0 / w / h)));
            try (Mats mats = new Mats()) {
                Mat tile = mats.add(image.render(x, y, w, h, scaled(w, scale), scaled(h, scale)));
                preprocessNs += System.nanoTime() - started;
                List<Point[]> detected = detect(tile, 1024);
                boxes += detected.size();
                progress.update("recognize", i + 1, tiles);
                List<Word> found = read(tile, detected, 0.35);
                long merge = System.nanoTime();
                for (Word word : found) {
                    double x0 = x + word.x0 * w / tile.cols(), y0 = y + word.y0 * h / tile.rows();
                    double x1 = x + word.x1 * w / tile.cols(), y1 = y + word.y1 * h / tile.rows();
                    double center = (vertical ? y0 + y1 : x0 + x1) / 2;
                    if (center >= start && center < end) {
                        words.add(new Word(word.text, word.confidence / 100, x0, y0, x1, y1, word.uncertain));
                    }
                }
                mergeNs += System.nanoTime() - merge;
            }
        }
        int retries = 0;
        for (int i = 0; i < words.size() && retries < 2; i++) {
            Word word = words.get(i);
            if (!word.uncertain || word.text.length() < 3 || !word.text.codePoints().anyMatch(c ->
                    (c >= '0' && c <= '9') || Character.UnicodeScript.of(c) == Character.UnicodeScript.HAN)) continue;
            check();
            retries++;
            long before = System.nanoTime();
            long oldDet = detNs, oldRec = recNs, oldPrep = preprocessNs;
            try {
                words.set(i, retry(image, word));
            } catch (OrtException | CvException | IllegalArgumentException e) {
                // 局部增强失败仍保留原词、原位置以及人工核对要求。
                check();
            }
            retryNs += System.nanoTime() - before;
            detNs = oldDet;
            recNs = oldRec;
            preprocessNs = oldPrep;
        }
        check();
        return words;
    }

    private static int scaled(int n, double factor) { return Math.max(1, (int)Math.round(n * factor)); }

    private Word retry(Image image, Word word) throws OrtException {
        int x = (int)word.x0, y = (int)word.y0;
        int w = (int)Math.ceil(word.x1) - x, h = (int)Math.ceil(word.y1) - y;
        double scale = Math.min(3, Math.min(96.0 / h, 768.0 / w));
        try (Mats mats = new Mats()) {
            Mat tile = mats.add(image.render(x, y, w, h, scaled(w, scale), scaled(h, scale)));
            boolean dark = Core.mean(tile).val[1] < 128;
            Mat gray = mats.empty();
            Imgproc.cvtColor(tile, gray, Imgproc.COLOR_BGR2GRAY);
            gray.convertTo(gray, -1, dark ? -1.5 : 1.5, dark ? 318.5 : -64);
            Imgproc.cvtColor(gray, tile, Imgproc.COLOR_GRAY2BGR);
            List<Word> items = read(tile, detect(tile, 512), 0);
            if (items.size() == 1) {
                Word better = items.get(0);
                if (better.confidence >= 85 && better.text.length() >= word.text.length()) {
                    // 复读不能缩小保护范围或解除核对标记。
                    return new Word(better.text, better.confidence / 100,
                            word.x0, word.y0, word.x1, word.y1, true);
                }
            }
        }
        return word;
    }

    private FloatBuffer floats(int n, boolean input) {
        FloatBuffer buffer = input ? inputBuffer : outputBuffer;
        if (buffer == null || buffer.capacity() < n) {
            buffer = ByteBuffer.allocateDirect(4 * n).order(ByteOrder.nativeOrder()).asFloatBuffer();
            if (input) inputBuffer = buffer;
            else outputBuffer = buffer;
        }
        buffer.clear();
        buffer.limit(n);
        return buffer.slice();
    }

    private static final float[][] DET_NORM = lookup(
            new double[]{0.485, 0.456, 0.406}, new double[]{0.229, 0.224, 0.225});
    private static final float[][] REC_NORM = lookup(
            new double[]{0.5, 0.5, 0.5}, new double[]{0.5, 0.5, 0.5});

    private static float[][] lookup(double[] mean, double[] std) {
        float[][] table = new float[3][256];
        for (int c = 0; c < 3; c++) for (int i = 0; i < 256; i++)
            table[c][i] = (float)((i / 255.0 - mean[c]) / std[c]);
        return table;
    }

    // 按行将 BGR 填入 NCHW，识别批次中较窄的文字右边补零。
    private void normalize(Mat bgr, int width, int height, int stride, FloatBuffer buffer, float[][] table) {
        try (Mats mats = new Mats()) {
            Mat resized = mats.empty();
            Imgproc.resize(bgr, resized, new Size(width, height), 0, 0, Imgproc.INTER_LINEAR);
            byte[] row = new byte[width * 3];
            float[] planes = new float[3 * stride];
            int base = buffer.position();
            for (int y = 0; y < height; y++) {
                if (y % 32 == 0) check();
                resized.get(y, 0, row);
                for (int x = 0; x < width; x++) {
                    planes[x] = table[0][row[3*x] & 255];
                    planes[x + stride] = table[1][row[3*x + 1] & 255];
                    planes[x + stride*2] = table[2][row[3*x + 2] & 255];
                }
                for (int c = 0; c < 3; c++) {
                    buffer.position(base + (c * height + y) * stride);
                    buffer.put(planes, c * stride, stride);
                }
            }
        }
    }

    private List<Point[]> detect(Mat tile, int limit) throws OrtException {
        check();
        long start = System.nanoTime();
        double scale = Math.min(1, (double)limit / Math.max(tile.rows(), tile.cols()));
        int w = 32 * scaled(tile.cols(), scale / 32), h = 32 * scaled(tile.rows(), scale / 32);
        FloatBuffer data = floats(3 * h * w, true);
        normalize(tile, w, h, w, data, DET_NORM);
        data.flip();
        long prepared = System.nanoTime();
        preprocessNs += prepared - start;
        check();
        FloatBuffer result = floats(w * h, false);
        try (OnnxTensor input = OnnxTensor.createTensor(models.env, data, new long[]{1, 3, h, w});
             OnnxTensor output = OnnxTensor.createTensor(models.env, result, new long[]{1, 1, h, w});
             OrtSession.Result out = models.det.run(Collections.singletonMap("x", input),
                     Collections.emptySet(), Collections.singletonMap("fetch_name_0", output), run)) {
            check();
            float[] scores = new float[w * h];
            result.get(scores);
            return Detection.boxes(scores, w, h, tile, this::check);
        } finally { detNs += System.nanoTime() - prepared; }
    }

    private static final class Sample {
        final int index, width, resized;
        final Detection.Crop crop;
        Sample(int index, Point[] q) {
            this.index = index;
            crop = new Detection.Crop(q);
            double ratio = crop.ratio();
            width = Math.min(3200, Math.max(320, (int)(48 * ratio)));
            resized = Math.min(width, (int)Math.ceil(48 * ratio));
        }
    }

    private List<Word> read(Mat tile, List<Point[]> boxes, double threshold) throws OrtException {
        long start = System.nanoTime();
        List<Sample> samples = new ArrayList<>();
        for (int i = 0; i < boxes.size(); i++) samples.add(new Sample(i, boxes.get(i)));
        samples.sort(Comparator.comparingInt(s -> s.width));
        Word[] words = new Word[boxes.size()];
        // 按宽度分组，长地址单独处理，避免让整批短词都产生 3200 宽的输出张量。
        for (int i = 0; i < samples.size();) {
            check();
            int end = i + 1;
            while (end < samples.size() && end - i < 2 && samples.get(end).width * (end - i + 1) <= 1280) end++;
            int width = samples.get(end - 1).width;
            FloatBuffer data = floats((end - i) * 3 * 48 * width, true);
            for (int j = i; j < end; j++) {
                Sample sample = samples.get(j);
                try (Mats mats = new Mats()) {
                    Mat crop = Detection.crop(tile, sample.crop, mats);
                    normalize(crop, sample.resized, 48, width, data, REC_NORM);
                }
            }
            data.flip();
            check();
            // 仅适用于构建阶段锁定并校验的 v6 small 模型。动态宽度的输出步数为 floor((W + 3) / 8)。
            int steps = (width + 3) / 8;
            FloatBuffer scores = floats((end - i) * steps * row.length, false);
            try (OnnxTensor input = OnnxTensor.createTensor(models.env, data, new long[]{end - i, 3, 48, width});
                 OnnxTensor output = OnnxTensor.createTensor(models.env, scores, new long[]{end - i, steps, row.length});
                 OrtSession.Result out = models.rec.run(Collections.singletonMap("x", input),
                         Collections.emptySet(), Collections.singletonMap("fetch_name_0", output), run)) {
                check();
                for (int j = i; j < end; j++) {
                    int index = samples.get(j).index;
                    words[index] = decode(scores, row, steps, models.dictionary, boxes.get(index), threshold);
                }
            }
            i = end;
        }
        recNs += System.nanoTime() - start;
        List<Word> result = new ArrayList<>();
        for (Word word : words) if (word != null) result.add(word);
        return result;
    }

    static Word decode(FloatBuffer scores, float[] row, int steps, String[] dict, Point[] q, double threshold) {
        StringBuilder text = new StringBuilder();
        double sum = 0;
        int previous = 0, count = 0;
        for (int t = 0; t < steps; t++) {
            scores.get(row);
            int best = 0;
            for (int k = 1; k < row.length; k++) if (row[k] > row[best]) best = k;
            if (best != 0 && best != previous) {
                text.append(dict[best - 1]);
                sum += row[best];
                count++;
            }
            previous = best;
        }
        double score = count == 0 ? 0 : sum / count;
        String value = text.toString().trim();
        if (value.isEmpty() || !Double.isFinite(score) || score < threshold) return null;
        double left = Double.MAX_VALUE, top = Double.MAX_VALUE, right = 0, bottom = 0;
        for (Point p : q) {
            left = Math.min(left, p.x);
            top = Math.min(top, p.y);
            right = Math.max(right, p.x);
            bottom = Math.max(bottom, p.y);
        }
        return left < right && top < bottom ? new Word(value, score, left, top, right, bottom, score < 0.75) : null;
    }
}
