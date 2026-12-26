package com.justenough.gallery.ocr;

import java.io.*;
import java.nio.*;
import java.nio.file.*;
import org.junit.Test;
import org.opencv.core.Point;
import static org.junit.Assert.*;

public class PaddleTest {
    private static final Point[] BOX = {
        new Point(5, 10), new Point(55, 8), new Point(57, 26), new Point(7, 28)
    };
    private static final String[] DICT = {"号", "1", " "};

    @Test public void repeatedLabelsNeedBlankAndOnlyEmittedScoresCount() {
        FloatBuffer rows = FloatBuffer.wrap(new float[]{
            0, .9f, 0, 0, 0, .6f, 0, 0, 0, 0, .8f, 0, 1, 0, 0, 0, 0, 0, .4f, 0
        });
        Paddle.Word word = Paddle.decode(rows, new float[4], 5, DICT, BOX, .35);
        assertEquals("号11", word.text);
        assertEquals(70, word.confidence, .001);
        assertTrue(word.uncertain);
        assertEquals(5, word.x0, 0);
        assertEquals(8, word.y0, 0);
        assertEquals(57, word.x1, 0);
        assertEquals(28, word.y1, 0);
        assertFalse(rows.hasRemaining());
    }

    @Test public void emptyLowScoreAndDegenerateBoxesDoNotBecomeWords() {
        for (float[] values : new float[][]{
                {1, 0, 0, 0}, {0, 0, 0, 1}, {.2f, .3f, .25f, .25f}}) {
            assertNull(Paddle.decode(FloatBuffer.wrap(values), new float[4], 1, DICT, BOX, .35));
        }
        assertNull(Paddle.decode(FloatBuffer.wrap(new float[]{0, 1, 0, 0}), new float[4], 1, DICT,
                new Point[]{new Point(10, 12), new Point(10, 42)}, .35));
    }

    @Test public void longImagesKeepWebTileBoundaries() {
        assertEquals(1, Paddle.parts(3000));
        assertEquals(2, Paddle.parts(3001));
        assertEquals(3, Paddle.parts(4800));
        assertEquals(5, Paddle.parts(10800));
        assertEquals(6, Paddle.parts(12000));
    }

    @Test public void missingOrTamperedAssetsFailBeforeNativeSessionCreation() {
        for (String broken : new String[]{"index", "dictionary", "det", "rec"}) {
            PaddleModels.Assets assets = new PaddleModels.Assets() {
                final Path root = Paths.get("build/generated/justEnough");
                public InputStream open(String path) throws IOException {
                    if (broken.equals("index")) throw new FileNotFoundException();
                    if (path.endsWith(".txt") && broken.equals("dictionary")) return new ByteArrayInputStream(new byte[1]);
                    return Files.newInputStream(root.resolve(path));
                }
                public ByteBuffer map(String path, long offset, int size) throws IOException {
                    if (path.endsWith(broken + ".tar")) return ByteBuffer.allocate(1);
                    try (RandomAccessFile file = new RandomAccessFile(root.resolve(path).toFile(), "r")) {
                        return file.getChannel().map(java.nio.channels.FileChannel.MapMode.READ_ONLY, offset, size);
                    }
                }
            };
            IOException error = assertThrows(IOException.class, () -> new PaddleModels(assets, 1));
            if (!broken.equals("index")) assertEquals("Invalid OCR asset", error.getMessage());
        }
    }
}
