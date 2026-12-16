import AppKit
import SwiftUI
import Combine
import UserNotifications
import WebKit
import UniformTypeIdentifiers

@MainActor final class PetModel: NSObject, ObservableObject, UNUserNotificationCenterDelegate {
    @Published var message = "你好呀，我是小序。\n我会陪你工作，到时间提醒你做下一件事。"
    @Published var bubble = true
    @Published var enabled = UserDefaults.standard.object(forKey: "reminders") as? Bool ?? true
    @Published var sound = UserDefaults.standard.object(forKey: "sound") as? Bool ?? false
    @Published var syncStatus = "日程保存在本机"
    @Published var scheduleSummary = "还没有日程，点击「日程设置」导入 Carl 的安排。"
    var store = AgendaStore(days: [])
    var shown: ScheduledBlock?
    var snooze: (ScheduledBlock, Date)?
    var timer: Timer?
    var openSettings: (() -> Void)?
    var openLogin: (() -> Void)?
    @Published var needsLogin = false
    static let deviceId: String = {
        if let id = UserDefaults.standard.string(forKey: "deviceId") { return id }
        let id = UUID().uuidString; UserDefaults.standard.set(id, forKey: "deviceId"); return id
    }()
    let file: URL
    var sent: Set<String>
    var completed: Set<String>

    override init() {
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("CarlPet", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        file = folder.appendingPathComponent("agenda.json")
        sent = Set(UserDefaults.standard.stringArray(forKey: "sent") ?? [])
        completed = Set(UserDefaults.standard.stringArray(forKey: "completed") ?? [])
        super.init()
        UNUserNotificationCenter.current().delegate = self
        let cached = try? Data(contentsOf: file)
        let initial = cached ?? Bundle.main.url(forResource: "initial-agenda", withExtension: "json").flatMap { try? Data(contentsOf: $0) }
        if let data = initial { do { try accept(data, merge: false, fromCache: cached != nil); describeNext() } catch { message = "日程暂时读不出来，请在设置中重新导入。" } }
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.tick() } }
        RunLoop.main.add(timer!, forMode: .common)
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.tick() } }
    }
    func accept(_ data: Data, merge: Bool, fromCloud: Bool = false, fromCache: Bool = false) throws {
        guard data.count <= 2_000_000 else { throw NSError(domain: "CarlPet", code: 2, userInfo: [NSLocalizedDescriptionKey: "日程文件过大。"]) }
        let incoming = try AgendaClock.validate(JSONDecoder().decode(AgendaStore.self, from: data))
        let incomingDates = Set(incoming.days.map(\.date))
        let previousCloud = Set(UserDefaults.standard.stringArray(forKey: "cloudDates") ?? [])
        let next = try AgendaClock.merge(current: merge ? store : AgendaStore(days: []), incoming: incoming, replacing: fromCloud ? previousCloud : [])
        let encoded = try JSONEncoder().encode(next)
        try encoded.write(to: file, options: .atomic)
        store = next
        let cloudDates = fromCloud ? incomingDates : fromCache ? previousCloud : merge ? previousCloud.subtracting(incomingDates) : []
        UserDefaults.standard.set(Array(cloudDates).sorted(), forKey: "cloudDates")
        let count = next.days.reduce(0) { $0 + $1.blocks.count }
        scheduleSummary = "已保存 \(next.days.count) 天、\(count) 个时间块（北京时间）。"
    }
    func requestNotifications() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
            DispatchQueue.main.async { self.message = granted ? "系统通知也准备好啦。\n我会在桌面气泡和通知中提醒你。" : "没关系，我仍会用桌面气泡提醒你。\n需要系统通知时，可到系统设置中允许。"; self.bubble = true }
        }
    }
    func say(_ value: String) { message = value; bubble = true }
    func setNeedsLogin(_ value: Bool) {
        guard value != needsLogin else { return }
        needsLogin = value
        if value { say("云端日程需要登录（或登录已过期）。\n点「去登录」登录 Devin；登录前我继续按本机日程提醒你。") }
    }
    func describeNext() {
        let now = Date(), all = AgendaClock.scheduled(store).filter { !completed.contains($0.key) }
        if let active = all.first(where: { $0.start <= now && now < $0.end }) {
            shown = active; say("现在专心做「\(active.block.title)」吧。\n\(active.block.start)—\(active.block.end)\(active.block.note.isEmpty ? "" : "\n" + active.block.note)")
        } else if let next = all.first(where: { $0.start > now }) {
            shown = nil; let day = next.date == AgendaClock.today() ? "今天" : next.date
            say("下一件是「\(next.block.title)」。\n\(day) \(next.block.start) 开始，我会提醒你。")
        } else { shown = nil; say(store.days.isEmpty ? "还没收到日程呢。\n让 Carl 排好后，在设置里导入给我吧。" : "接下来没有安排啦。\n休息一下，也可以请 Carl 更新日程。") }
    }
    func announce(_ item: ScheduledBlock, test: Bool = false) {
        shown = test ? nil : item
        say(test ? "叮！这是一条测试提醒。\n到时间时，我就会这样叫你。" : "到时间啦！\n该开始「\(item.block.title)」了。\n\(item.block.start)—\(item.block.end)\(item.block.note.isEmpty ? "" : "\n" + item.block.note)")
        if sound { NSSound(named: "Glass")?.play() }
        let content = UNMutableNotificationContent(); content.title = test ? "小序 · 测试提醒" : "小序 · 该开始啦"; content.body = test ? "我会在每个时间块开始时提醒你。" : "\(item.block.start)—\(item.block.end) \(item.block.title)"
        if sound { content.sound = .default }
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: test ? "carlpet-test" : item.key, content: content, trigger: nil)) { _ in }
    }
    func testReminder() {
        announce(ScheduledBlock(date: AgendaClock.today(), block: AgendaBlock(id: "test", start: "08:30", end: "09:00", title: "测试", note: "", kind: "focus")), test: true)
    }
    func tick() {
        guard enabled else { return }
        let now = Date()
        if let (item, when) = snooze, when <= now { snooze = nil; if item.end > now && !completed.contains(item.key) { announce(item) } }
        for item in AgendaClock.due(store, now: now) where !sent.contains(item.key) && !completed.contains(item.key) {
            sent.insert(item.key); UserDefaults.standard.set(Array(sent.sorted().suffix(2000)), forKey: "sent"); announce(item)
        }
    }
    func snoozeFive() {
        guard let item = shown else { describeNext(); return }
        snooze = (item, Date().addingTimeInterval(300)); say("好，5 分钟后再叫你。\n如果这个时间块已经结束，就不再打扰。")
    }
    func finish() {
        guard let item = shown else { describeNext(); return }
        completed.insert(item.key); UserDefaults.standard.set(Array(completed.sorted().suffix(2000)), forKey: "completed"); shown = nil; snooze = nil
        say("做得好，又完成了一件事！\n喝口水，下一段时间我会继续提醒你。")
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) { completionHandler([.banner, .sound]) }
}

struct PolyShape: Shape {
    let points: [CGPoint]
    func path(in r: CGRect) -> Path { var p = Path(); p.addLines(points); p.closeSubpath(); return p }
}
struct CatShoulders: Shape {
    func path(in r: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: 44, y: 104))
        p.addCurve(to: CGPoint(x: 62, y: 64), control1: CGPoint(x: 46, y: 88), control2: CGPoint(x: 56, y: 76))
        p.addLine(to: CGPoint(x: 104, y: 78))
        p.addCurve(to: CGPoint(x: 120, y: 104), control1: CGPoint(x: 110, y: 88), control2: CGPoint(x: 116, y: 96))
        p.closeSubpath()
        return p
    }
}
struct VectorBoxCat: View {
    @State private var tilt = false
    @State private var blink = false
    private let ink = Color(red: 0.12, green: 0.12, blue: 0.13)
    private let box = Color(red: 1.0, green: 0.97, blue: 0.42)
    private let flap = Color(red: 1.0, green: 0.97, blue: 0.42)
    private let blinkTimer = Timer.publish(every: 4.2, on: .main, in: .common).autoconnect()
    private func eye(_ x: CGFloat, _ y: CGFloat) -> some View {
        ZStack {
            Circle().fill(.white).frame(width: 18, height: 18)
            Ellipse().fill(ink).frame(width: 5, height: 9).rotationEffect(.degrees(35))
        }
        .scaleEffect(x: 1, y: blink ? 0.12 : 1)
        .position(x: x, y: y)
    }
    var body: some View {
        ZStack {
            CatShoulders().fill(ink)
            ZStack {
                PolyShape(points: [CGPoint(x: 80, y: 30), CGPoint(x: 103, y: 18), CGPoint(x: 107, y: 16), CGPoint(x: 104, y: 44)]).fill(ink)
                PolyShape(points: [CGPoint(x: 108, y: 50), CGPoint(x: 130, y: 54), CGPoint(x: 132, y: 57), CGPoint(x: 112, y: 76)]).fill(ink)
                Ellipse().fill(ink).frame(width: 64, height: 56).rotationEffect(.degrees(-28)).position(x: 90, y: 54)
                Circle().fill(ink).frame(width: 16, height: 16).position(x: 109, y: 72)
                eye(79, 46)
                eye(97, 64)
            }
            .rotationEffect(.degrees(tilt ? -6 : 4), anchor: UnitPoint(x: 92 / 180, y: 84 / 170))
            PolyShape(points: [CGPoint(x: 30, y: 102), CGPoint(x: 14, y: 134), CGPoint(x: 30, y: 134)]).fill(flap)
            PolyShape(points: [CGPoint(x: 150, y: 102), CGPoint(x: 166, y: 134), CGPoint(x: 150, y: 134)]).fill(flap)
            Rectangle().fill(box).frame(width: 120, height: 62).position(x: 90, y: 133)
            ForEach([53.0, 88.0], id: \.self) { x in
                ZStack(alignment: .bottom) {
                    Capsule().fill(ink).frame(width: 15, height: 11)
                    Rectangle().fill(box).frame(width: 1.4, height: 3)
                }.position(x: x, y: 104)
            }
        }
        .frame(width: 180, height: 170)
        .onAppear {
            withAnimation(.easeInOut(duration: 2.6).repeatForever(autoreverses: true)) { tilt = true }
        }
        .onReceive(blinkTimer) { _ in
            withAnimation(.easeInOut(duration: 0.08)) { blink = true }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.14) { withAnimation(.easeInOut(duration: 0.08)) { blink = false } }
        }
    }
}
struct BoxCatArt: View {
    let frames: [NSImage]
    var angle: Double
    var blink: Bool
    var lift: CGFloat = 0
    private static let k: CGFloat = 0.38
    private static let origin = CGPoint(x: 157, y: 387)
    private static let minAngle = -8.0
    private static let maxAngle = 8.0
    private static func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: (x - origin.x) * k, y: (y - origin.y) * k) }
    private let box = Color(red: 1.0, green: 0.98, blue: 0.40)
    private let ink = Color(red: 0.118, green: 0.118, blue: 0.118)
    var body: some View {
        let s = 270 * Self.k
        let c = Self.p(236 + 135, 386 + 135)
        let step = (Self.maxAngle - Self.minAngle) / Double(max(frames.count - 1, 1))
        let index = min(max(Int(((angle - Self.minAngle) / step).rounded()), 0), frames.count - 1)
        return ZStack {
            PolyShape(points: [Self.p(208, 618), Self.p(553, 618), Self.p(598, 715), Self.p(553, 715), Self.p(553, 910), Self.p(208, 910), Self.p(208, 715), Self.p(163, 715)]).fill(box)
            Image(nsImage: frames[index]).resizable().interpolation(.high).frame(width: s, height: s).position(x: c.x, y: c.y - lift)
            ZStack {
                ForEach([CGPoint(x: 296, y: 504), CGPoint(x: 369, y: 506)], id: \.x) { e in
                    Circle().fill(ink).frame(width: 50 * Self.k, height: 50 * Self.k)
                        .scaleEffect(x: 1, y: blink ? 1 : 0.001, anchor: .top)
                        .position(x: (e.x - 236) * Self.k, y: (e.y - 25 - 386) * Self.k + 0.5 * 50 * Self.k)
                }
            }
            .frame(width: s, height: s)
            .rotationEffect(.degrees(Self.minAngle + Double(index) * step), anchor: UnitPoint(x: 110 / 270.0, y: 190 / 270.0))
            .position(x: c.x, y: c.y - lift)
        }
        .frame(width: 190, height: 200)
    }
}

struct LittlePet: View {
    private static let frames: [NSImage] = {
        var list: [NSImage] = []
        while let url = Bundle.main.url(forResource: String(format: "cat-%02d", list.count), withExtension: "png"), let image = NSImage(contentsOf: url) { list.append(image) }
        return list
    }()
    private static let rest = 0.0
    private static let poses: [(t: Double, angle: Double, lift: Double)] = [
        (0, rest, 0), (3.2, rest, 0), (3.8, -7, 1), (5.0, -7, 1), (5.6, rest, 0), (8.0, rest, 0),
        (8.6, 6, 0), (9.8, 6, 0), (10.4, rest, 0), (11.0, rest, 0), (11.25, rest, -2.5), (11.5, rest, 0),
        (11.75, rest, -2.5), (12.0, rest, 0), (13.4, rest, 0), (13.8, rest, 5), (14.6, rest, 5), (15.0, rest, 0), (17.0, rest, 0)
    ]
    private static let blinks: [Double] = [1.6, 6.6, 6.9, 12.6, 16.0]
    static func pose(at time: Double) -> (angle: Double, lift: CGFloat, blink: Bool) {
        let t = time.truncatingRemainder(dividingBy: poses.last!.t)
        var angle = rest, lift = 0.0
        for (a, b) in zip(poses, poses.dropFirst()) where t >= a.t && t <= b.t {
            let u = (t - a.t) / (b.t - a.t), e = u * u * (3 - 2 * u)
            angle = a.angle + (b.angle - a.angle) * e; lift = a.lift + (b.lift - a.lift) * e
        }
        angle += 0.5 * sin(time * 2 * .pi / 4)
        return (angle, CGFloat(lift), blinks.contains { t >= $0 && t < $0 + 0.16 })
    }
    var body: some View {
        if Self.frames.count > 1 {
            TimelineView(.periodic(from: .now, by: 1.0 / 30)) { context in
                let p = Self.pose(at: context.date.timeIntervalSinceReferenceDate)
                BoxCatArt(frames: Self.frames, angle: p.angle, blink: p.blink, lift: p.lift)
            }
        } else {
            VectorBoxCat()
        }
    }
}

struct PetView: View {
    @ObservedObject var model: PetModel
    static func clamped(_ origin: NSPoint, size: NSSize, screen: NSScreen?) -> NSPoint {
        guard let area = screen?.visibleFrame else { return origin }
        let x = size.width >= area.width ? area.minX : min(max(origin.x, area.minX), area.maxX - size.width)
        let y = size.height >= area.height ? area.maxY - size.height : min(max(origin.y, area.minY), area.maxY - size.height)
        return NSPoint(x: x, y: y)
    }
    var body: some View {
        VStack(spacing: 2) {
            Spacer(minLength: 2)
            if model.bubble {
                VStack(alignment: .leading, spacing: 12) {
                    HStack { Text("小序 · 你的日程搭子").font(.system(size: 11, weight: .medium)).foregroundColor(.secondary); Spacer(); Button { model.bubble = false } label: { Image(systemName: "xmark") }.buttonStyle(.plain).accessibilityLabel("收起气泡") }
                    Text(model.message).font(.system(size: 14)).lineSpacing(5).lineLimit(6).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    if model.needsLogin { Button("去登录") { model.openLogin?() }.controlSize(.small).tint(.orange).buttonStyle(.borderedProminent) }
                    if model.shown != nil { HStack { Button("完成啦") { model.finish() }; Button("5 分钟后") { model.snoozeFive() } }.controlSize(.small) }
                    HStack { Button("接下来呢？") { model.describeNext() }; Spacer(); Button("日程设置") { model.openSettings?() } }.buttonStyle(.borderless).font(.system(size: 11))
                }.padding(16).frame(width: 300).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18)).overlay(RoundedRectangle(cornerRadius: 18).stroke(Color.white.opacity(0.75), lineWidth: 1)).shadow(color: .black.opacity(0.10), radius: 8, y: 3)
                Image(systemName: "arrowtriangle.down.fill").foregroundColor(Color(nsColor: .windowBackgroundColor)).font(.system(size: 15)).offset(y: -4)
            }
            LittlePet().onTapGesture { guard Date().timeIntervalSince(PetPanel.lastDragEnd) > 0.4 else { return }; if model.bubble { model.bubble = false } else { model.describeNext() } }.contextMenu { Button("日程设置") { model.openSettings?() }; Divider(); Button("退出小序") { NSApp.terminate(nil) } }.help("点我说话；右键可退出；拖动可移动桌宠")
            HStack(spacing: 16) { Text(model.needsLogin ? "云端日程需要登录" : model.enabled ? "小序陪着你" : "提醒已暂停").font(.system(size: 10)).foregroundColor(model.needsLogin ? .orange : .secondary); Button { model.openSettings?() } label: { Image(systemName: "gearshape") }.buttonStyle(.plain).accessibilityLabel("打开日程设置"); Button("退出") { NSApp.terminate(nil) }.buttonStyle(.plain).font(.system(size: 10)).help("退出小序") }.foregroundColor(.secondary).padding(.bottom, 8)
        }.padding(10).frame(width: 340, height: 460)
    }
}

final class PetPanel: NSPanel {
    static var lastDragEnd = Date.distantPast
    private var dragStart: (mouse: NSPoint, origin: NSPoint)?
    private var dragging = false
    override func sendEvent(_ event: NSEvent) {
        switch event.type {
        case .leftMouseDown:
            dragging = false
            dragStart = event.locationInWindow.y < 250 ? (NSEvent.mouseLocation, frame.origin) : nil
        case .leftMouseDragged:
            if let start = dragStart {
                let mouse = NSEvent.mouseLocation
                if dragging || hypot(mouse.x - start.mouse.x, mouse.y - start.mouse.y) > 3 {
                    dragging = true
                    let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? self.screen ?? NSScreen.main
                    setFrameOrigin(PetView.clamped(NSPoint(x: start.origin.x + mouse.x - start.mouse.x, y: start.origin.y + mouse.y - start.mouse.y), size: frame.size, screen: screen))
                    return
                }
            }
        case .leftMouseUp:
            if dragging { PetPanel.lastDragEnd = Date(); dragging = false }
            dragStart = nil
        default: break
        }
        super.sendEvent(event)
    }
}

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var panel: NSPanel!
    var settings: NSWindow?
    var status: NSStatusItem!
    var webWindow: NSWindow?
    var webView: WKWebView?
    var syncTimer: Timer?
    var syncing = false
    var retryTicks = 0
    var loginWatch: AnyCancellable?
    static func symbol(_ name: String, fallback: String, _ label: String) -> NSImage? {
        NSImage(systemSymbolName: name, accessibilityDescription: label)
            ?? NSImage(systemSymbolName: fallback, accessibilityDescription: label)
            ?? NSImage(systemSymbolName: "leaf.fill", accessibilityDescription: label)
    }
    let model = PetModel()
    func applicationDidFinishLaunching(_ notification: Foundation.Notification) {
        NSApp.setActivationPolicy(.accessory)
        panel = PetPanel(contentRect: NSRect(x: 0, y: 0, width: 340, height: 460), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isFloatingPanel = true; panel.level = .floating; panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]; panel.hidesOnDeactivate = false
        panel.backgroundColor = .clear; panel.isOpaque = false; panel.hasShadow = false; panel.isMovableByWindowBackground = false
        panel.contentView = NSHostingView(rootView: PetView(model: model))
        if !panel.setFrameUsingName("CarlPetPanel"), let screen = NSScreen.main { panel.setFrameOrigin(NSPoint(x: screen.visibleFrame.maxX - 360, y: screen.visibleFrame.minY + 20)) }
        panel.setFrameAutosaveName("CarlPetPanel")
        panel.setFrameOrigin(PetView.clamped(panel.frame.origin, size: panel.frame.size, screen: NSScreen.screens.first { $0.frame.intersects(panel.frame) } ?? NSScreen.main))
        panel.orderFrontRegardless(); model.openSettings = { [weak self] in self?.showSettings() }; model.openLogin = { [weak self] in self?.showLogin() }
        status = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        status.button?.image = AppDelegate.symbol("cat.fill", fallback: "pawprint.fill", "小序桌宠")
        let menu = NSMenu(); menu.addItem(withTitle: "显示小序", action: #selector(showPet), keyEquivalent: ""); menu.addItem(withTitle: "日程设置", action: #selector(showSettings), keyEquivalent: ","); menu.addItem(withTitle: "登录云端日程", action: #selector(showLogin), keyEquivalent: ""); menu.addItem(withTitle: "测试提醒", action: #selector(test), keyEquivalent: ""); menu.addItem(.separator()); menu.addItem(withTitle: "退出小序", action: #selector(quit), keyEquivalent: "q")
        for item in menu.items { item.target = self }; status.menu = menu
        loginWatch = model.$needsLogin.sink { [weak self] needs in
            self?.status.button?.image = (needs ? AppDelegate.symbol("exclamationmark.circle.fill", fallback: "exclamationmark.circle", "小序：云端日程需要登录") : AppDelegate.symbol("cat.fill", fallback: "pawprint.fill", "小序桌宠"))
            self?.status.button?.contentTintColor = needs ? .systemOrange : nil
        }
        let savedURL = UserDefaults.standard.string(forKey: "feedURL") ?? Bundle.main.object(forInfoDictionaryKey: "CarlAgendaURL") as? String ?? ""
        if !savedURL.isEmpty { connect(savedURL, show: false) }
        syncTimer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.pullCloud() } }
        model.tick()
    }
    @objc func showPet() { panel.orderFrontRegardless(); model.describeNext() }
    @objc func quit() { NSApp.terminate(nil) }
    @objc func showLogin() {
        let saved = UserDefaults.standard.string(forKey: "feedURL") ?? Bundle.main.object(forInfoDictionaryKey: "CarlAgendaURL") as? String ?? ""
        if saved.isEmpty { showSettings() } else { connect(saved, show: true) }
    }
    @objc func test() { panel.orderFrontRegardless(); model.testReminder() }
    @objc func showSettings() {
        if settings == nil {
            let view = SettingsView(model: model, importFile: { [weak self] in self?.importAgenda() }, connect: { [weak self] url in self?.connect(url, show: true) })
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 470), styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
            window.title = "小序 · 日程设置"; window.isReleasedWhenClosed = false; window.contentView = NSHostingView(rootView: view); window.center(); settings = window
        }
        NSApp.activate(ignoringOtherApps: true); settings?.makeKeyAndOrderFront(nil)
    }
    func importAgenda() {
        let picker = NSOpenPanel(); picker.allowedContentTypes = [.json]; picker.allowsMultipleSelection = false
        if picker.runModal() == .OK, let url = picker.url {
            do { try model.accept(Data(contentsOf: url), merge: true); model.syncStatus = "已从文件导入"; model.describeNext() }
            catch { model.syncStatus = "导入失败：\(error.localizedDescription)" }
        }
    }
    func connect(_ value: String, show: Bool) {
        guard let url = URL(string: value), url.scheme == "https", url.host != nil, url.user == nil, url.password == nil else { model.syncStatus = "请输入不含账号密码的 HTTPS 日程页地址。"; return }
        UserDefaults.standard.set(value, forKey: "feedURL")
        webWindow?.close()
        let web = WKWebView(frame: .zero); web.navigationDelegate = self; webView = web
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 740), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.title = "小序 · 云端日程（请登录 Devin 后保持连接）"; window.isReleasedWhenClosed = false; window.contentView = web; webWindow = window; window.center()
        if show { NSApp.activate(ignoringOtherApps: true); window.makeKeyAndOrderFront(nil) }
        web.load(URLRequest(url: url)); model.syncStatus = "正在连接；若需登录，请点击连接日程页。"
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { pullCloud() }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { cloudUnavailable() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { cloudUnavailable() }
    func cloudUnavailable() { model.syncStatus = "云端暂时连不上，继续使用本机日程提醒。" }
    func pullCloud() {
        guard !syncing, let web = webView, let source = URL(string: UserDefaults.standard.string(forKey: "feedURL") ?? "") else { return }
        guard let current = web.url, current.host == source.host, current.scheme == source.scheme, current.port == source.port else {
            if !web.isLoading, web.url != nil { model.setNeedsLogin(true) }
            retryTicks += 1
            if retryTicks >= 10, !web.isLoading, webWindow?.isVisible != true { retryTicks = 0; web.load(URLRequest(url: source)) }
            return
        }
        syncing = true
        web.callAsyncJavaScript("const r = await fetch('/api/agenda', {cache:'no-store'}); if (r.status === 401 || r.status === 403) return '__AUTH__'; if (!r.ok) throw new Error('连接失败'); return await r.text();", arguments: [:], in: nil, in: .page) { [weak self] outcome in
            guard let self = self else { return }; self.syncing = false
            if case .success(let result) = outcome, result as? String == "__AUTH__" { self.model.setNeedsLogin(true); self.model.syncStatus = "云端日程需要登录；本机提醒仍运行。"; return }
            guard case .success(let result) = outcome, let json = result as? String, let data = json.data(using: .utf8) else { self.model.syncStatus = "云端未同步；请连接日程页完成登录。本机提醒仍运行。"; self.retryTicks = 10; return }
            do {
                let remote = try JSONDecoder().decode(AgendaStore.self, from: data)
                try self.model.accept(data, merge: true, fromCloud: true)
                if let revision = remote.revision { self.model.syncStatus = "云端日程已存到本机 · 回执发送中"; self.sendReceipt(web, revision: revision) }
                else { self.model.syncStatus = "云端日程已存到本机 · 云端未给版本号，未发回执" }
                if self.model.needsLogin { self.model.setNeedsLogin(false); self.webWindow?.close(); self.model.say("云端日程连上啦。\n之后我每 30 秒自动同步一次。") }
                self.model.tick()
            } catch { self.model.syncStatus = "云端未同步，可能需要登录；继续使用本机日程。" }
        }
    }
    func sendReceipt(_ web: WKWebView, revision: String) {
        let receipt: [String: Any] = ["deviceId": PetModel.deviceId, "revision": revision, "remindersEnabled": model.enabled, "appVersion": "1.1.0"]
        guard let body = try? JSONSerialization.data(withJSONObject: receipt), let text = String(data: body, encoding: .utf8) else { return }
        web.callAsyncJavaScript("const r = await fetch('/api/sync-receipt', {method: 'POST', cache: 'no-store', headers: {'Content-Type': 'application/json'}, body}); return r.ok;", arguments: ["body": text], in: nil, in: .page) { [weak self] outcome in
            guard let self = self else { return }
            if case .success(let ok) = outcome, ok as? Bool == true { self.model.syncStatus = "云端已连接 · 每 30 秒同步一次" }
            else { self.model.syncStatus = "云端日程已存到本机 · 回执未送达，下次同步重试" }
        }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
}

struct SettingsView: View {
    @ObservedObject var model: PetModel
    var importFile: () -> Void
    var connect: (String) -> Void
    @State private var feedURL = UserDefaults.standard.string(forKey: "feedURL") ?? Bundle.main.object(forInfoDictionaryKey: "CarlAgendaURL") as? String ?? ""
    var body: some View {
        VStack(alignment: .leading, spacing: 17) {
            Text("你好，我是小序。").font(.system(size: 24, weight: .semibold))
            Text("我住在桌面上，按 Carl 排好的日程提醒你。点角色说话，拖动角色移动位置。").font(.system(size: 12)).foregroundColor(.secondary)
            Toggle("开启到点气泡提醒", isOn: $model.enabled).onChange(of: model.enabled) { UserDefaults.standard.set($0, forKey: "reminders") }
            Toggle("播放轻提示音", isOn: $model.sound).onChange(of: model.sound) { UserDefaults.standard.set($0, forKey: "sound") }
            HStack { Button("允许系统通知") { model.requestNotifications() }; Button("测试提醒") { model.testReminder() }; Spacer(); Button("退出小序") { NSApp.terminate(nil) } }
            Divider()
            Text(model.scheduleSummary).font(.system(size: 12))
            Text("本机安装编号：\(String(PetModel.deviceId.suffix(8)))").font(.system(size: 10)).foregroundColor(.secondary).textSelection(.enabled)
            Button("导入 Carl 的日程 JSON…", action: importFile)
            TextField("HTTPS 云端日程页地址（可选）", text: $feedURL).textFieldStyle(.roundedBorder)
            HStack { Button("连接日程页 / 登录") { connect(feedURL) }; Text(model.syncStatus).font(.system(size: 10)).foregroundColor(.secondary) }
            Text("云端日程由 Carl 更新，连接后自动同步；未连接时可导入文件。断网使用上次保存的日程。电脑休眠或退出小序后不能准时提醒；唤醒仅补发 10 分钟内仍在进行的任务。所有时间为北京时间。").font(.system(size: 10)).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }.padding(26).frame(width: 500, height: 470)
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.run()
}
