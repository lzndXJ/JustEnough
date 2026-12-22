package com.justenough.gallery;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.Random;

public class PngTransferTest {
    private static void reject(Runnable operation) {
        try {
            operation.run();
            throw new AssertionError("Expected rejection");
        } catch (IllegalArgumentException | IllegalStateException expected) {
            // 符合预期的非法参数或状态拦截。
        }
    }

    private static byte[] frame(byte[] png, int offset) {
        int n = Math.min(png.length - offset, PngTransfer.CHUNK);
        return ByteBuffer.allocate(n + 8).putInt(1).putInt(offset).put(png, offset, n).array();
    }

    public static void main(String[] args) throws Exception {
        BufferedImage image = new BufferedImage(480, 470, BufferedImage.TYPE_INT_RGB);
        Random random = new Random(7);
        for (int y = 0; y < image.getHeight(); y++) {
            for (int x = 0; x < image.getWidth(); x++) image.setRGB(x, y, random.nextInt());
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, "PNG", out);
        byte[] bytes = out.toByteArray();
        String hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        PngTransfer good = new PngTransfer(1, "save", bytes.length, hash);
        PngTransfer corrupt = new PngTransfer(1, "share", bytes.length, hash);
        reject(() -> new PngTransfer(1, "share", PngTransfer.MAX_SIZE + 1, hash));
        reject(() -> new PngTransfer(1, "download", bytes.length, hash));
        reject(() -> good.append(frame(bytes, PngTransfer.CHUNK)));
        reject(() -> good.read(0, 1, new byte[1]));
        byte[] wrong = frame(bytes, 0);
        wrong[3] = 2;
        reject(() -> good.append(wrong));
        wrong[3] = 1;
        wrong[8] = 0;
        reject(() -> good.append(wrong));

        for (int i = 0; i < bytes.length; i += PngTransfer.CHUNK) {
            byte[] block = frame(bytes, i);
            reject(good::seal);
            good.append(block);
            reject(() -> good.append(block));
            byte[] tampered = block.clone();
            tampered[30] ^= 1;
            corrupt.append(tampered);
        }
        reject(corrupt::seal);
        good.seal();
        reject(good::seal);
        out.reset();
        good.writeTo(out);
        if (!Arrays.equals(bytes, out.toByteArray())) throw new AssertionError("Output changed");
        good.verifySaved(new ByteArrayInputStream(out.toByteArray()));
        try {
            good.verifySaved(new ByteArrayInputStream(bytes, 0, bytes.length - 1));
            throw new AssertionError("Truncated output accepted");
        } catch (java.io.IOException expected) {
            // 符合预期的截断文件回读失败拦截。
        }
        for (int start : new int[]{0, PngTransfer.CHUNK - 11, 0, bytes.length - 1, bytes.length}) {
            byte[] target = new byte[131072];
            int n = good.read(start, target.length, target);
            if (n != Math.min(target.length, bytes.length - start) ||
                !Arrays.equals(bytes, start, start + n, target, 0, n)) throw new AssertionError("Seek failed");
        }
        System.out.println("PNG transfer, digest, readback, repeat reads and seek checks passed.");
    }
}
