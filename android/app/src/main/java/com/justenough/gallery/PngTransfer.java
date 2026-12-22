package com.justenough.gallery;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.List;

/** 单份已确认的 PNG 副本。直接复用 WebMessage 分块帧数组，避免分配第二份整图连续缓冲区。 */
final class PngTransfer {
    static final int CHUNK = 256 * 1024;
    static final int HEADER = 8;
    static final int MAX_SIZE = 64 * 1024 * 1024;
    private static final long PNG = 0x89504e470d0a1a0aL;

    final int id;
    final int size;
    final String action;
    private final String sha256;
    private final MessageDigest digest = newDigest();
    private final List<byte[]> frames = new ArrayList<>();
    private int received;
    private boolean sealed;

    PngTransfer(int id, String action, int size, String sha256) {
        if (id <= 0 || size < 45 || size > MAX_SIZE || !sha256.matches("[0-9a-f]{64}")
                || !("save".equals(action) || "share".equals(action))) {
            throw new IllegalArgumentException();
        }
        this.id = id;
        this.action = action;
        this.size = size;
        this.sha256 = sha256;
    }

    private static MessageDigest newDigest() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private boolean matches(byte[] bytes) {
        StringBuilder hex = new StringBuilder(64);
        for (byte b : bytes) {
            hex.append(Character.forDigit((b & 255) >> 4, 16));
            hex.append(Character.forDigit(b & 15, 16));
        }
        return sha256.contentEquals(hex);
    }

    int append(byte[] frame) {
        int count = frame.length - HEADER;
        if (sealed || count <= 0 || count != Math.min(CHUNK, size - received)) {
            throw new IllegalArgumentException();
        }
        ByteBuffer header = ByteBuffer.wrap(frame);
        if (header.getInt() != id || header.getInt() != received
                || (received == 0 && header.getLong() != PNG)) throw new IllegalArgumentException();
        digest.update(frame, HEADER, count);
        frames.add(frame);
        received += count;
        return received;
    }

    void seal() {
        if (sealed || received != size || !matches(digest.digest())) throw new IllegalStateException();
        sealed = true;
    }

    void writeTo(OutputStream stream) throws IOException {
        if (!sealed) throw new IllegalStateException();
        for (byte[] frame : frames) stream.write(frame, HEADER, frame.length - HEADER);
    }

    // MediaStore 可能延迟到关闭输出流时才暴露写入错误，发布到相册前先逐字节回读并核对摘要。
    void verifySaved(InputStream stream) throws IOException {
        if (!sealed) throw new IllegalStateException();
        MessageDigest check = newDigest();
        byte[] buffer = new byte[64 * 1024];
        int total = 0;
        int n;
        while ((n = stream.read(buffer)) > 0) {
            total += n;
            if (total > size) throw new IOException();
            check.update(buffer, 0, n);
        }
        if (total != size || !matches(check.digest())) throw new IOException();
    }

    int read(long offset, int count, byte[] target) {
        if (!sealed || offset < 0 || count < 0 || count > target.length) throw new IllegalArgumentException();
        if (offset >= size) return 0;
        int start = (int) offset;
        int length = Math.min(count, size - start);
        int copied = 0;
        while (copied < length) {
            int pos = start + copied;
            int n = Math.min(length - copied, CHUNK - pos % CHUNK);
            System.arraycopy(frames.get(pos / CHUNK), HEADER + pos % CHUNK, target, copied, n);
            copied += n;
        }
        return copied;
    }
}
