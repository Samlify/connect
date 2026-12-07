// The panel and the mark, drawn by hand in the Connect page's look (site/connect-page/page.html): no system buttons,
// fields or switches. Dark only, like the site, on a solid ground (William, 7 Dec: no glass). The spectrum is the logo's
// gradient.

import AppKit

// ---------- the mark: samlify-03.svg, eight leaves round a gap, in a 112 by 112 box ----------

// One leaf: two arcs of radius 39.1 between (56, 46) and (56, 6), as in the SVG, sampled into points.
private func leaf() -> [CGPoint] {
    let r = 39.1, half = 20.0, d = (r * r - half * half).squareRoot()
    var pts: [CGPoint] = []
    let arc = { (cx: Double, from: Double, to: Double) in
        for i in 0...16 {
            let a = from + (to - from) * Double(i) / 16
            pts.append(CGPoint(x: cx + r * cos(a), y: 26 + r * sin(a)))
        }
    }
    let a = atan2(half, d)
    arc(56 + d, .pi - a, .pi + a)  // the left side, bottom to top
    arc(56 - d, -a, a)              // the right side, top to bottom
    return pts
}

// The eight leaves in `rect`, y down (a flipped context).
func markPath(in rect: CGRect) -> NSBezierPath {
    let path = NSBezierPath()
    let s = rect.width / 112, base = leaf()
    for k in 0..<8 {
        let t = Double(k) * .pi / 4
        for (i, p) in base.enumerated() {
            let x = 56 + (p.x - 56) * cos(t) - (p.y - 56) * sin(t)
            let y = 56 + (p.x - 56) * sin(t) + (p.y - 56) * cos(t)
            let q = CGPoint(x: rect.minX + x * s, y: rect.minY + y * s)
            if i == 0 { path.move(to: q) } else { path.line(to: q) }
        }
        path.close()
    }
    return path
}

private func hex(_ v: UInt32) -> NSColor {
    NSColor(srgbRed: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
}

// The true logo: ONE diagonal gradient over all eight leaves, from (12, 0) to (96, 112).
func drawMark(in rect: CGRect) {
    let g = NSGradient(colors: [hex(0xF8D95B), hex(0xEE8CC2), hex(0x8554E7), hex(0x4D97EF)], atLocations: [0, 1.0 / 3, 2.0 / 3, 1], colorSpace: .sRGB)!
    NSGraphicsContext.saveGraphicsState()
    markPath(in: rect).addClip()
    let s = rect.width / 112
    g.draw(from: CGPoint(x: rect.minX + 12 * s, y: rect.minY), to: CGPoint(x: rect.minX + 96 * s, y: rect.minY + 112 * s), options: [.drawsBeforeStartingLocation, .drawsAfterEndingLocation])
    NSGraphicsContext.restoreGraphicsState()
}

// The menu bar image: one colour, a template, so it follows light and dark menu bars.
func menuBarImage() -> NSImage {
    let img = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { r in
        NSColor.black.setFill()
        markPath(in: r.insetBy(dx: 0.5, dy: 0.5)).fill()
        return true
    }
    img.isTemplate = true
    img.accessibilityDescription = "Samlify"
    return img
}

// ---------- tokens: the Connect page (site/connect-page/page.html), dark only like the site ----------

enum T {
    static let ground = hex(0x0C0D10), line = hex(0x24252C), lineHover = hex(0x3A3C45), dot = hex(0x4A4C55)
    static let ink = hex(0xF4F4F6), soft = hex(0xC9CCD3), dim = hex(0x8B8E97), violet = hex(0x8554E7)
    // The true logo's colours, left to right, at the given stops.
    static func spectrum(_ stops: [CGFloat] = [0, 1.0 / 3, 2.0 / 3, 1], colors: [UInt32] = [0xF8D95B, 0xEE8CC2, 0x8554E7, 0x4D97EF]) -> NSGradient {
        var at = stops
        return NSGradient(colors: colors.map(hex), atLocations: &at, colorSpace: .sRGB)!
    }
    static let figure = spectrum([0, 0.45, 0.75, 1])  // the big result
    static let bar = spectrum([0, 0.4, 0.75, 1])      // the setup screen's progress bar
    static let on = spectrum([0, 0.5, 1], colors: [0xF8D95B, 0xEE8CC2, 0x8554E7])  // "Samlify is on."
}

// ---------- the panel ----------

final class MeterView: NSView {
    static let width: CGFloat = 340
    static let radius: CGFloat = 16
    private let pad: CGFloat = 20, track: CGFloat = 150
    var readings = Readings()
    var words = Words(lang: .en)
    var now = Date()
    var busy = false { didSet { needsDisplay = true } }
    var failure: String? { didSet { needsDisplay = true } }
    var onToggle: (() -> Void)?
    private var pill = CGRect.zero
    private var hovering = false, pressing = false

    override var isFlipped: Bool { true }
    override var isOpaque: Bool { false }

    private func font(_ size: CGFloat, _ weight: NSFont.Weight = .regular) -> NSFont {
        let name = weight == .bold ? "Inter-Bold" : weight == .semibold ? "Inter-SemiBold" : weight == .medium ? "Inter-Medium" : "Inter-Regular"
        return NSFont(name: name, size: size) ?? NSFont.systemFont(ofSize: size, weight: weight)
    }
    private func attr(_ s: String, _ size: CGFloat, _ color: NSColor, _ weight: NSFont.Weight = .regular, right: Bool = false, track: CGFloat = 0, mono: Bool = false) -> NSAttributedString {
        let p = NSMutableParagraphStyle()
        p.lineBreakMode = .byWordWrapping
        p.lineHeightMultiple = 1.08
        if right { p.alignment = .right }
        let f = mono ? NSFont.monospacedSystemFont(ofSize: size, weight: weight) : font(size, weight)
        return NSAttributedString(string: s, attributes: [.font: f, .foregroundColor: color, .paragraphStyle: p, .kern: track * size])
    }
    // Draws `a` at the top of a box `width` wide and returns its height. With draw false it only measures.
    @discardableResult
    private func text(_ a: NSAttributedString, x: CGFloat, y: CGFloat, width: CGFloat, draw: Bool) -> CGFloat {
        let h = ceil(a.boundingRect(with: NSSize(width: width, height: 1000), options: [.usesLineFragmentOrigin, .usesFontLeading]).height)
        if draw { a.draw(with: CGRect(x: x, y: y, width: width, height: h), options: [.usesLineFragmentOrigin, .usesFontLeading]) }
        return h
    }
    private func width(_ a: NSAttributedString) -> CGFloat { ceil(a.size().width) }

    // One line of text in a gradient: its glyph outlines as a clip, the gradient through them across the line's width.
    // `baseline` is y down (this view is flipped), so each glyph is flipped. Returns the line's width.
    @discardableResult
    private func gradientLine(_ a: NSAttributedString, x: CGFloat, baseline: CGFloat, _ g: NSGradient, draw: Bool) -> CGFloat {
        let line = CTLineCreateWithAttributedString(a)
        let w = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
        guard draw, let ctx = NSGraphicsContext.current?.cgContext else { return w }
        let outline = CGMutablePath()
        for run in (CTLineGetGlyphRuns(line) as? [CTRun]) ?? [] {
            let n = CTRunGetGlyphCount(run)
            var glyphs = [CGGlyph](repeating: 0, count: n), pos = [CGPoint](repeating: .zero, count: n)
            CTRunGetGlyphs(run, CFRange(location: 0, length: n), &glyphs)
            CTRunGetPositions(run, CFRange(location: 0, length: n), &pos)
            guard let v = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName], CFGetTypeID(v as CFTypeRef) == CTFontGetTypeID() else { continue }
            let runFont = v as! CTFont
            for i in 0..<n {
                var m = CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: x + pos[i].x, ty: baseline - pos[i].y)
                if let p = CTFontCreatePathForGlyph(runFont, glyphs[i], &m) { outline.addPath(p) }
            }
        }
        guard !outline.isEmpty else { return w }
        ctx.saveGState()
        ctx.addPath(outline)
        ctx.clip()
        g.draw(from: CGPoint(x: x, y: 0), to: CGPoint(x: x + w, y: 0), options: [.drawsBeforeStartingLocation, .drawsAfterEndingLocation])
        ctx.restoreGState()
        return w
    }

    // The result, big in the logo's gradient with a small violet x after it, on one baseline. Returns its height.
    private func hero(_ figure: String, x: CGFloat, y: CGFloat, draw: Bool) -> CGFloat {
        let size: CGFloat = 52, f = font(size, .bold)
        // The line box of CSS line-height 1: the font's content centred in `size`.
        let baseline = y + (size - (f.ascender - f.descender)) / 2 + f.ascender
        let w = gradientLine(NSAttributedString(string: figure, attributes: [.font: f, .kern: -0.04 * size]), x: x, baseline: baseline, T.figure, draw: draw)
        if draw {
            let xf = font(22, .semibold)
            NSAttributedString(string: "x", attributes: [.font: xf, .foregroundColor: T.violet]).draw(at: CGPoint(x: x + w + 6, y: baseline - xf.ascender))
        }
        return size
    }

    // A window's bar as on the setup screen: the used part a block filled with the whole gradient, small corners, the
    // rest a grid of grey dots.
    private func bar(_ used: Int, x: CGFloat, y: CGFloat) {
        let h: CGFloat = 16
        T.dot.setFill()
        var cy = y + 2
        while cy < y + h {
            var cx = x + 2
            while cx < x + track { NSBezierPath(ovalIn: CGRect(x: cx - 0.8, y: cy - 0.8, width: 1.6, height: 1.6)).fill(); cx += 4 }
            cy += 4
        }
        guard used > 0 else { return }
        let fill = CGRect(x: x, y: y, width: max(2, round(track * CGFloat(min(used, 100)) / 100)), height: h)
        NSGraphicsContext.saveGraphicsState()
        NSBezierPath(roundedRect: fill, xRadius: 2, yRadius: 2).addClip()
        T.bar.draw(in: fill, angle: 0)  // the whole gradient across the used part, as in the approved mockup (7 Dec 2026)
        NSGraphicsContext.restoreGraphicsState()
    }

    private func divider(_ y: CGFloat, draw: Bool) {
        if draw { T.line.setFill(); CGRect(x: pad, y: y, width: MeterView.width - 2 * pad, height: 1).fill() }
    }

    // One pass lays out and (when `draw`) paints. Returns the height the panel needs.
    @discardableResult
    func layout(draw: Bool) -> CGFloat {
        let w = words, R = MeterView.radius, x = pad, inner = MeterView.width - 2 * pad
        if draw {
            // Solid ground, a 1px line round it. The window's own shadow follows this shape.
            T.ground.setFill(); NSBezierPath(roundedRect: bounds, xRadius: R, yRadius: R).fill()
            let edge = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: R - 0.5, yRadius: R - 0.5)
            edge.lineWidth = 1; T.line.setStroke(); edge.stroke()
        }
        var y: CGFloat = 20

        // The name: the true mark, then the word.
        let mark: CGFloat = 26
        if draw { drawMark(in: CGRect(x: x, y: y, width: mark, height: mark)) }
        let name = attr("Samlify", 17, T.ink, .semibold, track: -0.01)
        let nh = text(name, x: 0, y: 0, width: inner, draw: false)
        text(name, x: x + mark + 10, y: y + (mark - nh) / 2, width: inner - mark - 10, draw: draw)
        y += mark + 16

        // 1. Samlify this week.
        y += text(attr(w.samlifyWeek, 13, T.dim), x: x, y: y, width: inner, draw: draw) + 6
        // William, 7 Dec 2026: the big number alone, no sentence repeating it and no time stamps.
        if let times = readings.times, readings.counted != nil {
            y += hero(w.figure(times), x: x, y: y, draw: draw)
        } else {
            y += 2
            y += text(attr(w.meter(readings), 14, T.soft), x: x, y: y, width: inner, draw: draw)
        }
        y += 18
        divider(y, draw: draw)
        y += 1 + 18

        // 2. The Claude plan.
        y += text(attr(w.plan, 13, T.dim), x: x, y: y, width: inner, draw: draw)
        if readings.fiveHour == nil && readings.week == nil {
            y += 8
            y += text(attr(w.noLimits, 14, T.soft), x: x, y: y, width: inner, draw: draw)
        } else {
            for (label, win) in planRows(readings, w) {
                y += 14
                let l = attr(label, 14, T.ink)
                let lh = text(l, x: x, y: y, width: inner, draw: draw)
                guard let win = win else {
                    y += lh + 6
                    y += text(attr(w.noLimits, 12, T.dim), x: x, y: y, width: inner, draw: draw)
                    continue
                }
                y += lh
                y += 8
                let bh: CGFloat = 16
                if draw { bar(win.used, x: x, y: y) }
                let pc = attr(w.percent(win.used), 14, T.ink, mono: true)
                let ph = text(pc, x: 0, y: 0, width: inner, draw: false)
                text(pc, x: x + track + 10, y: y + (bh - ph) / 2, width: 60, draw: draw)
                y += bh
            }
        }
        y += 18
        divider(y, draw: draw)
        y += 1 + 18

        // 3. The state, and one pill to pause or resume. Only "on" is in the gradient; any other state is plain.
        let ph: CGFloat = 30
        let label = attr(readings.paused ? w.resume : w.pause, 13, busy ? T.dim : T.ink, .semibold)
        let lw = width(label)
        pill = CGRect(x: x + inner - (lw + 32), y: y, width: lw + 32, height: ph)
        let sw = inner - pill.width - 14
        let on = readings.state == .on
        let sh: CGFloat
        if on {
            let a = attr(w.state(.on), 14, T.ink, .bold)
            let f = font(14, .bold)
            sh = ceil(f.ascender - f.descender)
            let sy = y + (ph - sh) / 2
            gradientLine(a, x: x, baseline: sy + f.ascender, T.on, draw: draw)
        } else {
            // A word joiner after each slash, so an address wraps whole, never at its slash. Drawn only; the words are the same.
            let a = attr(w.state(readings.state).replacingOccurrences(of: "/", with: "/\u{2060}"), 13.5, T.soft)
            sh = text(a, x: x, y: 0, width: sw, draw: false)
            text(a, x: x, y: y + max(0, (ph - sh) / 2), width: sw, draw: draw)
        }
        if draw {
            let p = NSBezierPath(roundedRect: pill.insetBy(dx: 0.5, dy: 0.5), xRadius: ph / 2, yRadius: ph / 2)
            if !busy && (hovering || pressing) { NSColor(white: 1, alpha: pressing ? 0.08 : 0.04).setFill(); p.fill() }
            (hovering && !busy ? T.lineHover : T.line).setStroke(); p.lineWidth = 1; p.stroke()
            label.draw(at: CGPoint(x: pill.midX - lw / 2, y: pill.midY - label.size().height / 2))
        }
        y += max(ph, sh)
        if let f = failure {
            y += 10
            y += text(attr(f, 12, T.soft), x: x, y: y, width: inner, draw: draw)
        }
        return y + 20
    }

    func fittingHeight() -> CGFloat { layout(draw: false) }

    override func draw(_ dirtyRect: NSRect) { layout(draw: true) }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways], owner: self))
    }
    override func mouseMoved(with e: NSEvent) {
        let h = pill.contains(convert(e.locationInWindow, from: nil))
        if h != hovering { hovering = h; needsDisplay = true }
        if h { NSCursor.pointingHand.set() } else { NSCursor.arrow.set() }
    }
    override func mouseExited(with e: NSEvent) { hovering = false; NSCursor.arrow.set(); needsDisplay = true }
    override func mouseDown(with e: NSEvent) {
        pressing = pill.contains(convert(e.locationInWindow, from: nil)) && !busy
        needsDisplay = true
    }
    override func mouseUp(with e: NSEvent) {
        let hit = pressing && pill.contains(convert(e.locationInWindow, from: nil))
        pressing = false
        needsDisplay = true
        if hit { onToggle?() }
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    // Accessibility: the panel reads as its lines, and a press pauses or resumes.
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .group }
    override func accessibilityLabel() -> String? { lines(readings, words, now: now).joined(separator: " ") }
    override func accessibilityPerformPress() -> Bool { onToggle?(); return true }
}
