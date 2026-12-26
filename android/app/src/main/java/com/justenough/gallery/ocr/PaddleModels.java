package com.justenough.gallery.ocr;

import ai.onnxruntime.*;
import java.io.*;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;

/** tar 与网页共用。只映射已校验的 ONNX 区段，模型加载后不保留用户图像或推理输出。 */
public final class PaddleModels implements AutoCloseable {
    public interface Assets {
        InputStream open(String path) throws IOException;
        ByteBuffer map(String path, long offset, int size) throws IOException;
    }

    final OrtEnvironment env;
    final OrtSession det, rec;
    final String[] dictionary;
    public final int threads;
    public final long loadMs, initMs;

    private static void check(ByteBuffer data, String expected) throws Exception {
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        sha.update(data.duplicate());
        StringBuilder hex = new StringBuilder();
        for (byte b : sha.digest()) hex.append(String.format(Locale.ROOT, "%02x", b & 255));
        if (!hex.toString().equals(expected)) throw new IOException("Invalid OCR asset");
    }

    private static ByteBuffer model(Assets assets, Properties index, String kind) throws Exception {
        long start = Long.parseLong(index.getProperty(kind + ".offset"));
        int size = Integer.parseInt(index.getProperty(kind + ".size"));
        if (start < 0 || size <= 0 || size > 32 * 1024 * 1024) throw new IOException("Invalid model index");
        ByteBuffer bytes = assets.map("web/ocr-runtime/PP-OCRv6_small_" + kind + ".tar", start, size);
        check(bytes, index.getProperty(kind + ".sha256"));
        return bytes;
    }

    public PaddleModels(Assets assets, int threads) throws Exception {
        if (threads < 1 || threads > 4) throw new IllegalArgumentException();
        this.threads = threads;
        long start = System.nanoTime();
        Properties index = new Properties();
        try (InputStream in = assets.open("ocr-index.properties")) { index.load(in); }
        try (InputStream in = assets.open("ocr-dict.txt")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            for (int n; (n = in.read(chunk)) >= 0;) out.write(chunk, 0, n);
            byte[] text = out.toByteArray();
            check(ByteBuffer.wrap(text), index.getProperty("dict.sha256"));
            dictionary = new String(text, StandardCharsets.UTF_8).split("\n");
            if (dictionary.length != 18709) throw new IOException("Invalid OCR dictionary");
        }
        ByteBuffer detection = model(assets, index, "det");
        ByteBuffer recognition = model(assets, index, "rec");
        long loaded = System.nanoTime();
        loadMs = (loaded - start) / 1_000_000;
        env = OrtEnvironment.getEnvironment();
        try (OrtSession.SessionOptions opt = new OrtSession.SessionOptions()) {
            opt.setIntraOpNumThreads(threads);
            opt.setInterOpNumThreads(1);
            opt.addConfigEntry("session.intra_op.allow_spinning", "0");
            opt.setMemoryPatternOptimization(false);
            opt.setCPUArenaAllocator(false);
            det = env.createSession(detection, opt);
            try {
                rec = env.createSession(recognition, opt);
            } catch (Exception | Error e) {
                det.close();
                throw e;
            }
        }
        initMs = (System.nanoTime() - loaded) / 1_000_000;
    }

    @Override public void close() throws OrtException {
        try { rec.close(); } finally { det.close(); }
    }
}
