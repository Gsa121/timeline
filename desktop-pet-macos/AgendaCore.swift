import Foundation

struct AgendaBlock: Codable, Identifiable {
    var id: String
    var start: String
    var end: String
    var title: String
    var note: String
    var kind: String
}
struct AgendaDay: Codable { var date: String; var blocks: [AgendaBlock] }
struct AgendaStore: Codable {
    var revision: String?
    var updatedAt: String?
    var days: [AgendaDay]
}
struct ScheduledBlock {
    var date: String
    var block: AgendaBlock
    var start: Date { AgendaClock.date(date, block.start)! }
    var end: Date { AgendaClock.date(date, block.end)! }
    var key: String { "\(date):\(block.id):\(block.start)" }
}
enum AgendaClock {
    static let timezone = TimeZone(identifier: "Asia/Shanghai")!
    static func today(_ now: Date = Date()) -> String {
        let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = timezone; f.dateFormat = "yyyy-MM-dd"
        return f.string(from: now)
    }
    static func date(_ day: String, _ time: String) -> Date? {
        let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = timezone; f.dateFormat = "yyyy-MM-dd HH:mm"; f.isLenient = false
        guard let value = f.date(from: "\(day) \(time)"), f.string(from: value) == "\(day) \(time)" else { return nil }
        return value
    }
    static func validate(_ store: AgendaStore) throws -> AgendaStore {
        func fail(_ message: String) -> NSError { NSError(domain: "CarlPet", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
        guard store.days.count <= 366 else { throw fail("最多保存 366 天日程。") }
        var dates = Set<String>()
        for day in store.days {
            guard date(day.date, "12:00") != nil, dates.insert(day.date).inserted, day.blocks.count <= 32 else { throw fail("日期无效、重复或时间块过多。") }
            var ids = Set<String>(), lastEnd: Date?
            for b in day.blocks.sorted(by: { $0.start < $1.start }) {
                guard !b.id.isEmpty, b.id.count <= 80, ids.insert(b.id).inserted,
                      let start = date(day.date, b.start), let end = date(day.date, b.end), start < end,
                      b.start.count == 5, b.end.count == 5,
                      !b.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, b.title.count <= 140,
                      b.note.count <= 500, ["focus", "meeting", "review"].contains(b.kind) else { throw fail("时间块格式无效，请检查时间和任务名称。") }
                if let previous = lastEnd, start < previous { throw fail("时间块有重叠，请先调整时间。") }
                lastEnd = end
            }
        }
        return store
    }
    static func merge(current: AgendaStore, incoming: AgendaStore, replacing extra: Set<String> = [], now: Date = Date()) throws -> AgendaStore {
        let replaced = Set(incoming.days.map(\.date)).union(extra)
        var next = incoming
        next.days = (current.days.filter { !replaced.contains($0.date) } + incoming.days).sorted { $0.date < $1.date }
        let today = today(now)
        while try next.days.count > 366 || JSONEncoder().encode(next).count > 2_000_000 {
            guard let oldest = next.days.first, oldest.date < today else {
                throw NSError(domain: "CarlPet", code: 2, userInfo: [NSLocalizedDescriptionKey: "日程太多，请删减后再导入。"])
            }
            next.days.removeFirst()
        }
        return try validate(next)
    }
    static func scheduled(_ store: AgendaStore) -> [ScheduledBlock] {
        store.days.flatMap { day in day.blocks.map { ScheduledBlock(date: day.date, block: $0) } }.sorted { $0.start < $1.start }
    }
    static func due(_ store: AgendaStore, now: Date = Date()) -> [ScheduledBlock] {
        scheduled(store).filter { $0.date == today(now) && $0.start <= now && now < $0.end && now.timeIntervalSince($0.start) < 600 }
    }
}
