import AppKit

// Cubic shoulders taper into a long, almost horizontal foot. Clipped strata
// follow the same rising curve as the back, rather than outlining the stone.
func render(_ pixels: Int, _ variant: String, template: Bool = false) -> Data {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    let g = NSGraphicsContext(bitmapImageRep: bitmap)!.cgContext
    g.scaleBy(x: CGFloat(pixels)/100, y: CGFloat(pixels)/100)
    func color(_ rgb: Int) -> CGColor { NSColor(srgbRed: CGFloat(rgb >> 16)/255, green: CGFloat(rgb >> 8 & 255)/255, blue: CGFloat(rgb & 255)/255, alpha: 1).cgColor }
    let palette = variant == "B" ? [0x583A37,0xB16D53,0xBA7958,0xF4CF98] : variant == "C" ? [0x123F3E,0x447A70,0x7EADA0,0xDBE8CA] : [0x273447,0x607285,0x84929E,0xE8E4D7]
    func wash(_ lo: Int,_ hi: Int, _ bottom: CGPoint, _ top: CGPoint) {
        let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: [color(lo),color(hi)] as CFArray, locations: [0,1])!
        g.drawLinearGradient(gradient, start: bottom, end: top, options: [.drawsBeforeStartLocation,.drawsAfterEndLocation])
    }
    if !template {
        g.addPath(CGPath(roundedRect: CGRect(x: 5,y: 5,width: 90,height: 90), cornerWidth: 20,cornerHeight: 20,transform:nil)); g.clip()
        wash(palette[0],palette[1],CGPoint(x:75,y:10),CGPoint(x:30,y:94))
        g.setFillColor(NSColor(white:0,alpha:0.22).cgColor); g.fillEllipse(in:CGRect(x:17,y:23,width:68,height:6))
    } else { g.translateBy(x:-14,y:-12); g.scaleBy(x:1.28,y:1.28) }
    let rock = CGMutablePath(); rock.move(to:CGPoint(x:19,y:29))
    func curve(_ a:Int,_ b:Int,_ c:Int,_ d:Int,_ x:Int,_ y:Int) { rock.addCurve(to:CGPoint(x:x,y:y),control1:CGPoint(x:a,y:b),control2:CGPoint(x:c,y:d)) }
    curve(14,32,19,48,25,57);curve(32,67,43,73,54,72);curve(64,72,69,65,74,58);curve(80,50,87,39,83,31);curve(81,26,74,26,62,26);curve(43,26,25,25,19,29);rock.closeSubpath();g.addPath(rock);g.clip()
    if template { g.setFillColor(NSColor.black.cgColor);g.fill(CGRect(x:0,y:0,width:100,height:100)) }
    else {
        wash(palette[2],palette[3],CGPoint(x:57,y:26),CGPoint(x:44,y:69));g.setLineCap(.round)
        for (y,w) in [(38,1.1),(41,0.5),(54,0.7)] { g.move(to:CGPoint(x:14,y:y-5));g.addCurve(to:CGPoint(x:84,y:y+5),control1:CGPoint(x:40,y:y+6),control2:CGPoint(x:54,y:y-8));g.setStrokeColor(NSColor(white:0.2,alpha:0.28).cgColor);g.setLineWidth(w);g.strokePath() }
    }
    g.flush();return bitmap.representation(using:.png,properties:[:])!
}
let dir=URL(fileURLWithPath:CommandLine.arguments[1])
if CommandLine.arguments.contains("--variants") {
    for v in ["A","B","C"] {try render(512,v).write(to:dir.appendingPathComponent("WB-06-icon-\(v).png"))}
} else {
    for size in [16,32,128,256,512] {for scale in 1...2 {let name="icon_\(size)x\(size)"+(scale==2 ? "@2x":"")+".png";try render(size*scale,"A").write(to:dir.appendingPathComponent(name))}}
    try render(36,"A",template:true).write(to:dir.deletingLastPathComponent().appendingPathComponent("RockTemplate.png"))
}
