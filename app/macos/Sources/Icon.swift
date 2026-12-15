#if ICON_TOOL
import CoreGraphics
import Foundation
import ImageIO

// Build only. Coordinates, superellipse exponents, gradients and occlusion
// ellipses from cairn/icon.svg and cairn/template.svg, in their own viewBoxes.
private let rgb = CGColorSpace(name: CGColorSpace.sRGB)!
private func color(_ hex: Int, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat(hex >> 16) / 255, green: CGFloat((hex >> 8) & 255) / 255,
            blue: CGFloat(hex & 255) / 255, alpha: alpha)
}
private func stone(_ cx: Double, _ cy: Double, _ rx: Double, _ ry: Double,
                   top: Double = 2.3, bottom: Double = 3.2, tilt: Double = 0,
                   skew: Double = 0, steps: Int = 240) -> CGPath {
    let path = CGMutablePath()
    for i in 0..<steps {
        let t = 2 * Double.pi * Double(i) / Double(steps)
        let power = 2 / (sin(t) > 0 ? bottom : top)
        let y = ry * copysign(pow(abs(sin(t)), power), sin(t))
        let x = rx * copysign(pow(abs(cos(t)), power), cos(t)) + skew * y
        let p = CGPoint(x: cx + x * cos(tilt) - y * sin(tilt), y: cy + x * sin(tilt) + y * cos(tilt))
        if i == 0 { path.move(to: p) } else { path.addLine(to: p) }
    }
    path.closeSubpath()
    return path
}
private func draw(_ c: CGContext, scale: CGFloat) {
    func layer(_ path: CGPath, _ start: Double, _ end: Double, _ a: Int, _ b: Int, effects: () -> Void) {
        c.saveGState(); c.addPath(path); c.clip()
        let fill = CGGradient(colorsSpace: rgb, colors: [color(a), color(b)] as CFArray, locations: nil)!
        c.drawLinearGradient(fill, start: CGPoint(x: 0, y: start), end: CGPoint(x: 0, y: end), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        effects(); c.restoreGState()
    }
    func glow(_ x: Double, _ y: Double, _ rx: Double, _ ry: Double, _ tint: Int, _ alpha: Double) {
        c.saveGState(); c.translateBy(x: x, y: y); c.scaleBy(x: rx, y: ry)
        let g = CGGradient(colorsSpace: rgb, colors: [color(tint, alpha), color(tint, 0)] as CFArray, locations: nil)!
        c.drawRadialGradient(g, startCenter: .zero, startRadius: 0, endCenter: .zero, endRadius: 1, options: [])
        c.restoreGState()
    }
    let bg = stone(256, 256, 206, 206, top: 5, bottom: 5, steps: 360)
    c.saveGState()
    c.setShadow(offset: CGSize(width: 0, height: -5 * scale), blur: 12 * scale, color: color(0, 0.28))
    c.addPath(bg); c.setFillColor(color(0x173337)); c.fillPath(); c.restoreGState()
    layer(bg, 50, 462, 0x4A817A, 0x173337) {
        glow(256, 230, 210, 210, 0xffffff, 0.16)
        glow(256, 378, 150, 16, 0x06181A, 0.55)
    }
    layer(stone(256, 318, 130, 56), 262, 374, 0xC9BDA9, 0x8F8270) {
        glow(226, 284, 90, 20, 0xffffff, 0.55 * 0.38)
        glow(247, 266, 104, 16, 0x2A2219, 0.42)
    }
    layer(stone(247, 228, 86, 38, bottom: 3, tilt: -0.04, skew: 0.05), 190, 266, 0xE3DACB, 0xB4A894) {
        glow(225, 206, 60, 14, 0xffffff, 0.55 * 0.45)
        glow(263, 194, 66, 13, 0x2A2219, 0.42)
    }
    layer(stone(263, 162, 52, 30, top: 2.1, bottom: 2.8, tilt: 0.06, skew: -0.04), 132, 192, 0xFBF8F2, 0xDCD3C5) {
        glow(245, 144, 28, 10, 0xffffff, 0.55 * 0.7)
    }
}
private func png(_ url: URL, pixels: Int, template: Bool = false) {
    let c = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
                      space: rgb, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let scale = CGFloat(pixels) / (template ? 18 : 512)
    c.translateBy(x: 0, y: CGFloat(pixels)); c.scaleBy(x: scale, y: -scale)
    if template {
        c.addPath(stone(9, 13.9, 7.6, 2.75, steps: 96))
        c.addPath(stone(8.75, 8.15, 5.2, 2.05, bottom: 3, tilt: -0.04, steps: 96))
        c.addPath(stone(9.3, 3.35, 3.35, 1.75, top: 2.1, bottom: 2.8, tilt: 0.06, steps: 96))
        c.setFillColor(color(0)); c.fillPath()
    } else { draw(c, scale: scale) }
    let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, c.makeImage()!, nil)
    precondition(CGImageDestinationFinalize(dest))
}
@main struct IconTool {
    static func main() {
        let dir = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        for size in [16, 32, 128, 256, 512] {
            for scale in [1, 2] {
                let suffix = scale == 1 ? "" : "@2x"
                png(dir.appendingPathComponent("icon_\(size)x\(size)\(suffix).png"), pixels: size * scale)
            }
        }
        png(dir.deletingLastPathComponent().appendingPathComponent("RockTemplate.png"), pixels: 36, template: true)
    }
}
#endif
