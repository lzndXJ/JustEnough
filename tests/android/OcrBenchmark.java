package com.justenough.gallery.ocr;

import com.google.gson.Gson;
import java.io.*;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import org.opencv.core.*;
import org.opencv.imgcodecs.Imgcodecs;
import org.opencv.imgproc.Imgproc;

/** 只由基准脚本通过匿名管道传入合成图。标准输出是返回浏览器的临时数据通道，不写入报告。 */
public final class OcrBenchmark {
    private static final Path ROOT = Path.of("android/app/build/generated/justEnough");

    private static final PaddleModels.Assets ASSETS = new PaddleModels.Assets() {
        public InputStream open(String path) throws IOException {
            return Files.newInputStream(ROOT.resolve(path));
        }

        public ByteBuffer map(String path, long offset, int size) throws IOException {
            try (FileChannel file = FileChannel.open(ROOT.resolve(path))) {
                return file.map(FileChannel.MapMode.READ_ONLY, offset, size);
            }
        }
    };

    private record Source(Mat bgr) implements Paddle.Image {
        public int width() { return bgr.cols(); }
        public int height() { return bgr.rows(); }

        public Mat render(int x, int y, int w, int h, int width, int height) {
            Mat crop = bgr.submat(new Rect(x, y, w, h));
            Mat tile = new Mat();
            try {
                Imgproc.resize(crop, tile, new Size(width, height), 0, 0, Imgproc.INTER_LINEAR);
                return tile;
            } catch (RuntimeException | Error e) {
                tile.release();
                throw e;
            } finally { crop.release(); }
        }
    }

    private static double ms(long ns) { return ns / 1_000_000.0; }

    private static Map<String, Object> recognize(PaddleModels models, boolean reused, byte[] data,
                                                 int width, int height, long start, double readMs) throws Exception {
        Map<String, Object> metrics = new LinkedHashMap<>();
        List<Object> words = new ArrayList<>();
        long decode = System.nanoTime();
        try (Detection.Mats mats = new Detection.Mats(); Paddle engine = new Paddle(models)) {
            Mat encoded = mats.add(new MatOfByte(data));
            Mat bgr = mats.add(Imgcodecs.imdecode(encoded, Imgcodecs.IMREAD_COLOR));
            if (width != bgr.cols() || height != bgr.rows()) throw new IOException("Unexpected image dimensions");
            metrics.put("decodeMs", ms(System.nanoTime() - decode));
            for (Paddle.Word w : engine.recognize(new Source(bgr), (stage, part, total) -> {})) {
                words.add(Map.of("text", w.text, "confidence", w.confidence, "uncertain", w.uncertain,
                        "bbox", Map.of("x0", w.x0, "y0", w.y0, "x1", w.x1, "y1", w.y1)));
            }
            metrics.put("preprocessMs", ms(engine.preprocessNs));
            metrics.put("detMs", ms(engine.detNs));
            metrics.put("recMs", ms(engine.recNs));
            metrics.put("retryMs", ms(engine.retryNs));
            metrics.put("mergeMs", ms(engine.mergeNs));
            metrics.put("tiles", engine.tiles);
            metrics.put("boxes", engine.boxes);
        }
        metrics.put("readMs", readMs);
        metrics.put("threads", models.threads);
        metrics.put("reused", reused);
        metrics.put("loadMs", reused ? 0 : models.loadMs);
        metrics.put("initMs", reused ? 0 : models.initMs);
        metrics.put("nativeMs", ms(System.nanoTime() - start));
        return Map.of("words", words, "metrics", metrics);
    }

    public static void main(String[] args) throws Exception {
        int threads = Integer.parseInt(args[0]);
        Gson gson = new Gson();
        PaddleModels models = null;
        try (DataInputStream in = new DataInputStream(System.in);
             PrintWriter out = new PrintWriter(System.out, true, StandardCharsets.UTF_8)) {
            while (true) {
                int w;
                try { w = in.readInt(); } catch (EOFException done) { break; }
                long start = System.nanoTime();
                int h = in.readInt(), size = in.readInt();
                if (w < 1 || h < 1 || w > 12000 || h > 12000 || (long) w * h > 12_000_000
                        || size < 1 || size > 15 * 1024 * 1024) throw new IOException("Invalid benchmark input");
                byte[] bytes = new byte[size];
                in.readFully(bytes);
                double readMs = ms(System.nanoTime() - start);
                boolean reused = models != null;
                if (!reused) {
                    nu.pattern.OpenCV.loadLocally();
                    Core.setNumThreads(1);
                    models = new PaddleModels(ASSETS, threads);
                }
                out.println(gson.toJson(recognize(models, reused, bytes, w, h, start, readMs)));
            }
        } finally {
            if (models != null) models.close();
        }
    }
}
