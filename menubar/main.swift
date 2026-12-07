// Samlify Connect in the menu bar (7 December 2026). The mark in the menu bar; a click opens a small panel with the
// Claude plan's two windows, this week's result and pause or resume. It reads Samlify Connect's own files on click and
// every 60 seconds, never more, and has no network code at all. Pause and resume run the same command as the terminal:
// `samlify-connect pause` or `resume`, with the node and the entry point setup gave it.
//
//   Samlify Connect --dir <Samlify Connect's folder> --node <node> --cli <bin/samlify-connect.mjs>
//   ... --install --agent <file.plist> [--claude-config <dir>]   the login item (run by samlify-connect menubar on)
//   ... --print [--now <epoch s>] [--lang sv|en]                 the panel's text, one line each (self check, tests)
//   ... --snapshot <file.png> [--now ...] [--lang sv|en]         the panel as a picture (proof, never at run time)

import AppKit

let args = CommandLine.arguments
func arg(_ name: String) -> String? {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    return args[i + 1]
}
let dir = URL(fileURLWithPath: arg("--dir") ?? FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/Samlify/connect").path, isDirectory: true)
let fixedNow: Date? = arg("--now").flatMap(Double.init).map { s in Date(timeIntervalSince1970: s) }
let lang: Lang = arg("--lang") == "sv" ? .sv : arg("--lang") == "en" ? .en : systemLang()

// The login item, added by the app itself so the npm package stays small (src/menubar.mjs runs it; `menubar off` takes
// it out without the app): one launch agent for this user that starts this app at login with the folder, node and
// entry point it was given. Where the agent file goes, and so its label, is src/menubar.mjs agentFile's to say, never
// this app's: the person's own (~/Library/LaunchAgents/com.samlify.connect.menubar.plist) for Samlify's own folder, one
// of its own inside a folder set by SAMLIFY_CONNECT_HOME. A label that is not ours is refused. CLAUDE_CONFIG_DIR goes
// into the agent when given, so pause and resume act on the same Claude Code as the terminal. Says what it did, in both
// languages like the terminal. Exit 0 when done.
let LABEL = "com.samlify.connect.menubar"
func launchctl(_ a: [String]) -> Int32 {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: ProcessInfo.processInfo.environment["SAMLIFY_LAUNCHCTL"] ?? "/bin/launchctl")
    p.arguments = a
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    do { try p.run() } catch { return 1 }
    p.waitUntilExit()
    return p.terminationStatus
}
if args.contains("--install") {
    guard let exe = Bundle.main.executablePath, let a = arg("--agent"), a.hasPrefix("/"), let d = arg("--dir"), let node = arg("--node"), let cli = arg("--cli") else { exit(1) }
    let file = URL(fileURLWithPath: a)
    let label = file.deletingPathExtension().lastPathComponent
    guard file.pathExtension == "plist", label == LABEL || label.hasPrefix(LABEL + ".") else { exit(1) }
    let domain = "gui/\(getuid())"
    _ = launchctl(["bootout", "\(domain)/\(label)"])
    var plist: [String: Any] = [
        "Label": label,
        "ProgramArguments": [exe, "--dir", d, "--node", node, "--cli", cli],
        "RunAtLoad": true,
        "LimitLoadToSessionType": "Aqua",
        "ProcessType": "Interactive",
    ]
    if let c = arg("--claude-config") { plist["EnvironmentVariables"] = ["CLAUDE_CONFIG_DIR": c] }
    do {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0).write(to: file, options: .atomic)
    } catch { exit(1) }
    if launchctl(["bootstrap", domain, file.path]) == 0 {
        print("Samlify finns i menyraden. Av: samlify-connect menubar off\nSamlify is in the menu bar. Off: samlify-connect menubar off")
    } else if label == LABEL {
        // Only the person's own agent, in ~/Library/LaunchAgents, starts at the next login.
        print("Samlify visas i menyraden från nästa inloggning. Av: samlify-connect menubar off\nSamlify shows in the menu bar from your next login. Off: samlify-connect menubar off")
    } else {
        exit(1)
    }
    exit(0)
}

if args.contains("--print") {
    let now = fixedNow ?? Date()
    for l in lines(read(dir: dir, now: now), Words(lang: lang), now: now) { print(l) }
    exit(0)
}

if let out = arg("--snapshot") {
    // The panel on a plain dark desktop with a soft shadow, as the window shows it. Dark only, like the site.
    let now = fixedNow ?? Date()
    let v = MeterView(frame: .zero)
    v.appearance = NSAppearance(named: .darkAqua)
    v.readings = read(dir: dir, now: now)
    v.words = Words(lang: lang)
    v.now = now
    let size = NSSize(width: MeterView.width, height: v.fittingHeight())
    v.frame = CGRect(origin: .zero, size: size)
    let margin: CGFloat = 60, scale: CGFloat = 2
    let full = NSSize(width: size.width + 2 * margin, height: size.height + 2 * margin)
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(full.width * scale), pixelsHigh: Int(full.height * scale), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    rep.size = full
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSImage(size: full, flipped: true) { _ in
        NSColor(srgbRed: 42 / 255, green: 43 / 255, blue: 48 / 255, alpha: 1).setFill(); CGRect(origin: .zero, size: full).fill()
        NSGraphicsContext.saveGraphicsState()
        let sh = NSShadow(); sh.shadowColor = NSColor(white: 0, alpha: 0.5); sh.shadowBlurRadius = 40; sh.shadowOffset = NSSize(width: 0, height: -15); sh.set()
        NSColor.black.setFill()
        NSBezierPath(roundedRect: CGRect(x: margin, y: margin, width: size.width, height: size.height), xRadius: MeterView.radius, yRadius: MeterView.radius).fill()
        NSGraphicsContext.restoreGraphicsState()
        NSGraphicsContext.current?.cgContext.translateBy(x: margin, y: margin)
        v.appearance!.performAsCurrentDrawingAppearance { v.layout(draw: true) }
        return true
    }.draw(in: CGRect(origin: .zero, size: full))
    NSGraphicsContext.restoreGraphicsState()
    guard let png = rep.representation(using: .png, properties: [:]), (try? png.write(to: URL(fileURLWithPath: out))) != nil else { exit(1) }
    exit(0)
}

final class Floating: NSPanel {
    override var canBecomeKey: Bool { true }
}

final class App: NSObject, NSApplicationDelegate {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    let view = MeterView(frame: .zero)
    var panel: Floating?
    var outside: Any?
    var timer: Timer?

    func applicationDidFinishLaunching(_ n: Notification) {
        item.button?.image = menuBarImage()
        item.button?.setAccessibilityLabel("Samlify")
        item.button?.target = self
        item.button?.action = #selector(toggle)
        view.words = Words(lang: lang)
        view.onToggle = { [weak self] in self?.pauseOrResume() }
        refresh()
        // Every 60 seconds, with slack so the system can group it with other work.
        let t = Timer(timeInterval: 60, repeats: true) { [weak self] _ in self?.refresh() }
        t.tolerance = 10
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    func refresh() {
        view.now = Date()
        view.readings = read(dir: dir, now: view.now)
        // Anything but on (paused, not connected, the plan not active) shows as a dimmed mark, visible without a click.
        item.button?.appearsDisabled = view.readings.state != .on
        if let p = panel, p.isVisible { fit(p) }
        view.needsDisplay = true
    }

    func fit(_ p: NSPanel) {
        let h = view.fittingHeight()
        guard let b = item.button, let w = b.window else { return }
        let at = w.convertToScreen(b.convert(b.bounds, to: nil))
        let screen = (w.screen ?? NSScreen.main)?.visibleFrame ?? .zero
        var x = at.maxX - MeterView.width
        x = min(max(x, screen.minX + 8), screen.maxX - MeterView.width - 8)
        p.setFrame(CGRect(x: x, y: at.minY - 6 - h, width: MeterView.width, height: h), display: true)
        view.frame = CGRect(x: 0, y: 0, width: MeterView.width, height: h)
        // Drawn now, so the window's shadow is taken from the new shape.
        p.display()
        p.invalidateShadow()
    }

    @objc func toggle() {
        if let p = panel, p.isVisible { close(); return }
        view.failure = nil
        let p = panel ?? {
            let p = Floating(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
            p.isOpaque = false
            p.backgroundColor = .clear
            p.hasShadow = true
            p.level = .popUpMenu
            p.collectionBehavior = [.canJoinAllSpaces, .transient, .ignoresCycle]
            self.view.appearance = NSAppearance(named: .darkAqua)
            p.contentView = self.view
            return p
        }()
        panel = p
        refresh()
        fit(p)
        p.orderFrontRegardless()
        outside = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in self?.close() }
    }

    func close() {
        panel?.orderOut(nil)
        if let o = outside { NSEvent.removeMonitor(o); outside = nil }
    }

    // The terminal's command, run as is. The state shown afterwards is the file's, never the one hoped for.
    func pauseOrResume() {
        guard !view.busy else { return }
        let verb = view.readings.paused ? "resume" : "pause"
        let want = verb == "pause"
        view.failure = nil
        guard let node = arg("--node"), let cli = arg("--cli"), FileManager.default.isExecutableFile(atPath: node), FileManager.default.fileExists(atPath: cli) else {
            view.failure = view.words.failed(verb)
            return
        }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [cli, verb]
        var env = ProcessInfo.processInfo.environment
        env["SAMLIFY_CONNECT_HOME"] = dir.path
        p.environment = env
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        view.busy = true
        let done = { [weak self] (ok: Bool) in
            guard let self = self, self.view.busy else { return }
            self.view.busy = false
            self.refresh()
            if !ok || self.view.readings.paused != want { self.view.failure = self.view.words.failed(verb) }
            if let pn = self.panel, pn.isVisible { self.fit(pn) }
        }
        p.terminationHandler = { proc in
            let ok = proc.terminationStatus == 0
            DispatchQueue.main.async { done(ok) }
        }
        do { try p.run() } catch { done(false); return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) {
            if p.isRunning { p.terminate(); done(false) }
        }
    }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
