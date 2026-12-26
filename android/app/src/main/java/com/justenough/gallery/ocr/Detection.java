package com.justenough.gallery.ocr;

import org.opencv.core.*;
import org.opencv.imgproc.Imgproc;
import java.util.*;

/** PP-OCRv6 small 的 DB 后处理。轮廓评分与裁剪在当前分片上完成。 */
final class Detection {
    // OpenCV 的 ROI 也持有原矩阵的引用。统一在异常、取消和正常完成时释放。
    static final class Mats implements AutoCloseable {
        private final ArrayList<Mat> refs = new ArrayList<>();
        <T extends Mat> T add(T m) { refs.add(m); return m; }
        Mat empty() { return add(new Mat()); }
        public void close() {
            for (int i = refs.size() - 1; i >= 0; --i) refs.get(i).release();
        }
    }

    static double distance(Point a, Point b) { return Math.hypot(b.x - a.x, b.y - a.y); }

    private static Point[] rectangle(Point[] points, double minSide) {
        MatOfPoint2f curve = new MatOfPoint2f(points);
        try {
            RotatedRect rect = Imgproc.minAreaRect(curve);
            if (Math.min(rect.size.height, rect.size.width) < minSide) return null;
            Point[] q = new Point[4];
            rect.points(q);
            Arrays.sort(q, Comparator.comparingDouble(p -> p.x));
            int left = q[1].y > q[0].y ? 0 : 1;
            int right = q[3].y > q[2].y ? 2 : 3;
            return new Point[]{ q[left], q[right], q[5 - right], q[1 - left] };
        } finally { curve.release(); }
    }

    private static int clamp(double n, int max) { return (int) Math.max(0, Math.min(max, n)); }

    private static boolean strong(Mat prob, Point[] box) {
        double x = prob.cols(), y = prob.rows(), right = 0, bottom = 0;
        for (Point p : box) {
            x = Math.min(x, p.x);
            y = Math.min(y, p.y);
            right = Math.max(right, p.x);
            bottom = Math.max(bottom, p.y);
        }
        int x0 = clamp(x, prob.cols() - 1), y0 = clamp(y, prob.rows() - 1);
        int w = clamp(Math.ceil(right), prob.cols() - 1) - x0 + 1;
        int h = clamp(Math.ceil(bottom), prob.rows() - 1) - y0 + 1;
        try (Mats mats = new Mats()) {
            Mat roi = mats.add(prob.submat(new Rect(x0, y0, w, h)));
            Mat mask = mats.add(Mat.zeros(h, w, CvType.CV_8UC1));
            Point[] shifted = new Point[4];
            for (int i = 0; i < 4; i++) shifted[i] = new Point((int)(box[i].x - x0), (int)(box[i].y - y0));
            MatOfPoint polygon = mats.add(new MatOfPoint(shifted));
            Imgproc.fillPoly(mask, Collections.singletonList(polygon), new Scalar(1));
            return Core.mean(roi, mask).val[0] >= 0.45;
        }
    }

    // 对四边形做圆角外扩，距离为面积 * unclip_ratio / 周长，离散圆弧误差为 0.25 像素。
    private static Point[] expand(Point[] quad) {
        double w = distance(quad[0], quad[1]), h = distance(quad[1], quad[2]);
        double radius = w * h * 1.4 / (2 * (w + h));
        double step = 2 * Math.acos(1 - 0.25 / Math.max(radius, 1));
        double[] angle = new double[4];
        for (int i = 0; i < 4; i++) {
            Point a = quad[i], b = quad[(i + 1) % 4];
            angle[i] = Math.atan2((int)b.y - (int)a.y, (int)b.x - (int)a.x) - Math.PI / 2;
        }
        List<Point> expanded = new ArrayList<>();
        for (int i = 0; i < 4; i++) {
            Point p = quad[i];
            double start = angle[(i + 3) % 4];
            double arc = (angle[i] - start + 2 * Math.PI) % (2 * Math.PI);
            int count = Math.max(1, (int)Math.round(arc / step));
            for (int k = 0; k <= count; k++) {
                double a = k == count ? angle[i] : start + k * step;
                expanded.add(new Point(Math.round((int)p.x + radius * Math.cos(a)),
                                       Math.round((int)p.y + radius * Math.sin(a))));
            }
        }
        return rectangle(expanded.toArray(new Point[0]), 5);
    }

    static List<Point[]> boxes(float[] scores, int w, int h, Mat tile, Runnable check) {
        List<MatOfPoint> contours = new ArrayList<>();
        try (Mats mats = new Mats()) {
            Mat pred = mats.add(new Mat(h, w, CvType.CV_32F));
            pred.put(0, 0, scores);
            Mat mask = mats.empty();
            Core.compare(pred, new Scalar(0.2), mask, Core.CMP_GT);
            Imgproc.findContours(mask, contours, mats.empty(), Imgproc.RETR_LIST, Imgproc.CHAIN_APPROX_SIMPLE);
            List<Point[]> boxes = new ArrayList<>();
            for (int i = 0; i < Math.min(contours.size(), 3000); i++) {
                check.run();
                MatOfPoint contour = contours.get(i);
                if (contour.rows() < 4) continue;
                Point[] mini = rectangle(contour.toArray(), 3);
                if (mini == null || !strong(pred, mini)) continue;
                Point[] q = expand(mini);
                if (q == null) continue;
                for (Point p : q) {
                    p.x = clamp(Math.round(p.x * tile.cols() / w), tile.cols());
                    p.y = clamp(Math.round(p.y * tile.rows() / h), tile.rows());
                }
                boxes.add(q);
            }
            boxes.sort(Comparator.<Point[]>comparingDouble(q -> q[0].y).thenComparingDouble(q -> q[0].x));
            for (int i = 1; i < boxes.size(); i++) {
                for (int j = i; j > 0; j--) {
                    Point a = boxes.get(j - 1)[0], b = boxes.get(j)[0];
                    if (Math.abs(a.y - b.y) >= 10 || a.x <= b.x) break;
                    Collections.swap(boxes, j - 1, j);
                }
            }
            return boxes;
        } finally { for (Mat c : contours) c.release(); }
    }

    // 贴边框经裁剪后可能不再是矩形。分组、缩放和实际透视变换必须使用同一个最小外接矩形。
    static final class Crop {
        final Point[] q;
        final int w, h;
        Crop(Point[] poly) {
            q = rectangle(poly, 1);
            if (q == null) throw new IllegalArgumentException("Invalid text box");
            w = Math.max(1, (int)Math.max(distance(q[0], q[1]), distance(q[2], q[3])));
            h = Math.max(1, (int)Math.max(distance(q[0], q[3]), distance(q[1], q[2])));
        }
        boolean rotated() { return h >= 1.5 * w; }
        double ratio() { return rotated() ? (double)h / w : (double)w / h; }
    }

    static Mat crop(Mat tile, Crop region, Mats mats) {
        int w = region.w, h = region.h;
        Mat src = mats.add(new MatOfPoint2f(region.q));
        Mat dst = mats.add(new MatOfPoint2f(new Point(), new Point(w, 0), new Point(w, h), new Point(0, h)));
        Mat transform = mats.add(Imgproc.getPerspectiveTransform(src, dst));
        Mat crop = mats.empty();
        Imgproc.warpPerspective(tile, crop, transform, new Size(w, h), Imgproc.INTER_CUBIC, Core.BORDER_REPLICATE);
        if (region.rotated()) Core.rotate(crop, crop, Core.ROTATE_90_COUNTERCLOCKWISE);
        return crop;
    }
}
