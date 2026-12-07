// Samlify Connect in the menu bar: what it reads and what it says (7 December 2026).
// It reads Samlify Connect's own files in its folder on this computer, and nothing else:
//   limits.json      the Claude plan's two windows as Claude Code reported them (src/limits.mjs)
//   meter.json       this week's measured result, written by the background sync (bin/samlify-connect.mjs)
//   paused           there while Samlify is paused (src/off.mjs)
//   device.json      there once this computer is connected (only whether it is there; never read)
//   usage.json       what Samlify last said of the account: ok, plan or removed (src/usage.mjs noteAccess)
//   exclusions.json  the projects Samlify is off in; one that does not read means off everywhere (src/off.mjs)
// No network. Every sentence below is true of what was read; a number that does not read is not shown (fails closed).

import Foundation

enum Lang { case sv, en }

// Swedish when the system's first language is Swedish, like the rest of Samlify Connect.
func systemLang() -> Lang {
    (Locale.preferredLanguages.first ?? "en").lowercased().hasPrefix("sv") ? .sv : .en
}

struct Window {
    let used: Int      // whole percent, 0 to 100
    let resets: Date
    let seen: Date     // when Claude Code reported these numbers
}

// Whether Samlify is on, under the same local state the prompt hook (src/hook.mjs runHook) and the terminal read. "On" is
// said only when every part of it is known: not paused, connected, the account last answered ok, and the exclusion list
// reads. Anything else that is known is said as the terminal says it; what is not known gets a neutral line.
enum State { case on, paused, notConnected, planOff, removed, unknown }

struct Readings {
    var fiveHour: Window?
    var week: Window?
    // limits.json holds a five hour window at all. Claude Code reports none on plans without that limit (measured on the
    // 20x plan: seven_day only), and then the panel has no five hour row.
    var fiveHourReported = false
    var times: Double?  // only when it passes the same rule as the session start line (src/hook.mjs meterLine)
    var counted: Date?  // when meter.json was written, with times
    var nothingMeasured = false  // meter.json is not there yet, or counts no measured save: the "real building" line is true
    var state: State = .unknown
    var paused: Bool { state == .paused }
}

// The largest result shown. A number above it is not believed and not shown (fails closed).
let MAX_TIMES = 20.0

// A JSON object from a small file, or nil. Larger than 64 KB is not one of ours.
private func object(at url: URL) -> [String: Any]? {
    guard let h = try? FileHandle(forReadingFrom: url) else { return nil }
    defer { try? h.close() }
    guard let data = try? h.read(upToCount: 65_537), data.count <= 65_536 else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
}

// A finite number, never a true or false (JSONSerialization gives both as NSNumber).
private func number(_ v: Any?) -> Double? {
    guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    let d = n.doubleValue
    return d.isFinite ? d : nil
}

private func wholeNumber(_ v: Any?) -> Double? {
    guard let d = number(v), d == d.rounded(), abs(d) <= 9_007_199_254_740_991 else { return nil }
    return d
}

private let dayMs = 86_400_000.0
// A clock a little ahead on the writing side is allowed; more than that and the time does not read.
private let SKEW_MS = 60_000.0

// One window of limits.json under the rules of src/limits.mjs (readLimits, windowsOf): used 0 to 1000, a reset between
// 2020 and 2100, seen at a time that is known, at most 8 days ago and before its reset, and a reset still to come.
private func window(_ raw: Any?, nowMs: Double) -> Window? {
    guard let w = raw as? [String: Any],
          let used = number(w["used"]), used >= 0, used <= 1000,
          let resets = wholeNumber(w["resets"]), resets >= 1_577_836_800, resets <= 4_102_444_800,
          let at = wholeNumber(w["at"]), at > 0 else { return nil }
    guard nowMs - at <= 8 * dayMs, at <= nowMs + SKEW_MS, resets * 1000 > nowMs, at <= resets * 1000 else { return nil }
    // As limits.mjs keeps it (one decimal), then as windowsOf reports it (whole, at most 100).
    let kept = (used * 10).rounded(.toNearestOrAwayFromZero) / 10
    return Window(used: min(100, Int(kept.rounded(.toNearestOrAwayFromZero))), resets: Date(timeIntervalSince1970: resets), seen: Date(timeIntervalSince1970: at / 1000))
}

func read(dir: URL, now: Date) -> Readings {
    let nowMs = now.timeIntervalSince1970 * 1000
    var r = Readings()
    if let l = object(at: dir.appendingPathComponent("limits.json")) {
        r.fiveHour = window(l["five_hour"], nowMs: nowMs)
        r.fiveHourReported = l["five_hour"] != nil && !(l["five_hour"] is NSNull)
        r.week = window(l["seven_day"], nowMs: nowMs)
    }
    // The rule of meterLine: at least one measured save, 1.1 times or more, counted within 7 days; and at most MAX_TIMES.
    let meter = dir.appendingPathComponent("meter.json")
    let m = object(at: meter)
    if let m = m,
       let measured = number(m["measured"]), measured >= 1,
       let times = number(m["times"]), times >= 1.1, times <= MAX_TIMES,
       let at = number(m["at"]), at > 0, nowMs - at < 7 * dayMs, at <= nowMs + SKEW_MS {
        r.times = times
        r.counted = Date(timeIntervalSince1970: at / 1000)
    } else if m == nil ? !exists(meter) : wholeNumber(m?["measured"]) == 0 {
        r.nothingMeasured = true
    }
    r.state = state(dir)
    return r
}

private func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path) }

private func state(_ dir: URL) -> State {
    if exists(dir.appendingPathComponent("paused")) { return .paused }
    if !exists(dir.appendingPathComponent("device.json")) { return .notConnected }
    switch object(at: dir.appendingPathComponent("usage.json"))?["access"] as? String {
    case "plan": return .planOff
    case "removed": return .removed
    case "ok": break
    default: return .unknown
    }
    // A list that is there must read as src/off.mjs reads it (absolute paths), else Samlify is off everywhere.
    let ex = dir.appendingPathComponent("exclusions.json")
    if exists(ex) {
        guard let paths = object(at: ex)?["paths"] as? [Any], paths.allSatisfy({ p in (p as? String)?.hasPrefix("/") == true }) else { return .unknown }
    }
    return .on
}

// One decimal, as JavaScript's toFixed(1) gives it in the terminal: the nearest, and on an exact half the larger. A
// double is an exact half at one decimal only when four times it is an odd whole number (x.25, x.75).
func oneDecimal(_ t: Double) -> String {
    let q = t * 4
    return String(format: "%.1f", q == q.rounded() && q.truncatingRemainder(dividingBy: 2) != 0 ? t + 0.01 : t)
}

// ---------- the words ----------

struct Words {
    let lang: Lang
    var sv: Bool { lang == .sv }

    var plan: String { sv ? "Din Claude-plan" : "Your Claude plan" }
    var fiveHours: String { sv ? "De här 5 timmarna" : "These 5 hours" }
    var thisWeek: String { sv ? "Den här veckan" : "This week" }
    var noLimits: String { sv ? "Visas efter din nästa chatt." : "Shows after your next chat." }
    func used(_ p: Int) -> String { sv ? "\(p) % använt" : "\(p) % used" }
    func resetsAt(_ w: Window, now: Date) -> String { (sv ? "Nollställs " : "Resets ") + when(w.resets, now: now) }
    // When Claude Code reported the number: the percent is as of then, never said to be now.
    func seenAt(_ w: Window, now: Date) -> String { (sv ? "Sett " : "Seen ") + when(w.seen, now: now) }
    func resets(_ w: Window, now: Date) -> String { "\(resetsAt(w, now: now)). \(seenAt(w, now: now))." }
    // The bar's figure, tight in both languages as the setup screen's bar writes it (a space splits it in monospace).
    func percent(_ p: Int) -> String { "\(p)%" }

    var samlifyWeek: String { sv ? "Samlify den här veckan" : "Samlify this week" }
    func went(_ t: Double) -> String {
        let s = oneDecimal(t)
        return sv ? "Din plan räckte \(s.replacingOccurrences(of: ".", with: ",")) gånger längre." : "Your plan went \(s) times as far."
    }
    // The same number as `went`, rounded the same way, as the panel's big figure (the panel adds a small x).
    func figure(_ t: Double) -> String {
        let s = oneDecimal(t)
        return sv ? s.replacingOccurrences(of: ".", with: ",") : s
    }
    func counted(_ d: Date, now: Date) -> String { sv ? "Räknat \(when(d, now: now))." : "Counted \(when(d, now: now))." }
    var nothingYet: String {
        sv ? "Inget att visa ännu. Det syns efter en dag av riktigt byggande."
           : "Nothing to show yet. It shows after a day of real building."
    }
    var nothingThisWeek: String { sv ? "Inget att visa den här veckan." : "Nothing to show this week." }
    func meter(_ r: Readings) -> String { r.nothingMeasured ? nothingYet : nothingThisWeek }

    // The state, as the terminal says it (bin/samlify-connect.mjs status, src/tools.mjs PLAN_LINE and REMOVED_LINE).
    func state(_ s: State) -> String {
        switch s {
        case .on: return sv ? "Samlify är på." : "Samlify is on."
        case .paused: return sv ? "Pausad: Claude Code körs utan Samlify." : "Paused: Claude Code runs without Samlify."
        case .notConnected: return sv ? "Inte kopplad: samlify.com/account/connect" : "Not connected: samlify.com/account/connect"
        case .planOff: return sv ? "Din Samlify-plan är inte aktiv: samlify.com/konto" : "Your Samlify plan is not active: samlify.com/konto"
        case .removed: return sv ? "Den här datorn är borttagen från ditt konto: samlify.com/account/connect" : "This computer was removed from your account: samlify.com/account/connect"
        case .unknown: return sv ? "Inte pausad." : "Not paused."
        }
    }
    var pause: String { sv ? "Pausa" : "Pause" }
    var resume: String { sv ? "Slå på" : "Resume" }
    func failed(_ verb: String) -> String {
        sv ? "Det gick inte. Kör samlify-connect \(verb) i Terminal." : "That did not work. Run samlify-connect \(verb) in Terminal."
    }

    // A time as the person reads it, in this computer's time zone: 16:00 today, tomorrow 09:00, Thu 09:00 within the
    // week, else the date. Day and time come from the same moment and the same calendar.
    func when(_ d: Date, now: Date) -> String {
        let cal = Calendar.current
        let f = DateFormatter()
        f.locale = Locale(identifier: sv ? "sv_SE" : "en_US")
        f.timeZone = cal.timeZone
        f.setLocalizedDateFormatFromTemplate("jmm")
        let time = f.string(from: d)
        if cal.isDate(d, inSameDayAs: now) { return time }
        if let next = cal.date(byAdding: .day, value: 1, to: now), cal.isDate(d, inSameDayAs: next) { return sv ? "i morgon \(time)" : "tomorrow \(time)" }
        if let prev = cal.date(byAdding: .day, value: -1, to: now), cal.isDate(d, inSameDayAs: prev) { return sv ? "i går \(time)" : "yesterday \(time)" }
        let days = abs(cal.dateComponents([.day], from: cal.startOfDay(for: now), to: cal.startOfDay(for: d)).day ?? 99)
        f.setLocalizedDateFormatFromTemplate(days < 7 ? "EEEjmm" : "dMMMjmm")
        return f.string(from: d)
    }
}

// The plan's rows, for the panel and for `lines` alike. Only called with at least one window known. A plan Claude Code
// reports no five hour window for gets no five hour row; one it did report, but not freshly, shows after the next chat.
func planRows(_ r: Readings, _ w: Words) -> [(String, Window?)] {
    let five = r.fiveHour != nil || r.fiveHourReported || r.week == nil
    return (five ? [(w.fiveHours, r.fiveHour)] : []) + [(w.thisWeek, r.week)]
}

// The panel's text, top to bottom, for the self check (--print), the tests and VoiceOver.
func lines(_ r: Readings, _ w: Words, now: Date) -> [String] {
    var out = [w.plan]
    if r.fiveHour == nil && r.week == nil {
        out.append(w.noLimits)
    } else {
        for (label, win) in planRows(r, w) {
            if let win = win { out.append("\(label): \(w.used(win.used)). \(w.resets(win, now: now))") }
            else { out.append("\(label): \(w.noLimits)") }
        }
    }
    out.append(w.samlifyWeek)
    if let t = r.times, let c = r.counted { out.append(w.went(t)); out.append(w.counted(c, now: now)) } else { out.append(w.meter(r)) }
    out.append(w.state(r.state))
    out.append(r.paused ? w.resume : w.pause)
    return out
}
