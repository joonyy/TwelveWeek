import EventKit
import Foundation

@MainActor
final class ReminderSync {
  static let shared = ReminderSync()
  private let service: Service

  init(service: Service = Service()) { self.service = service }
  private var running = false

  func availableLists() async throws -> [EKCalendar] {
    let store = EKEventStore()
    guard try await store.requestFullAccessToReminders() else {
      throw SyncError("설정에서 미리 알림 전체 접근을 허용해주세요.")
    }
    return store.calendars(for: .reminder).filter(\.allowsContentModifications)
      .sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
  }

  func pair(code: String, active: String, archive: String) async throws {
    guard !running else { throw SyncError("동기화가 끝난 뒤 연결해주세요.") }
    running = true
    defer { running = false }
    let store = EKEventStore()
    let lists = try calendars(store, active, archive)
    guard lists[0].source.sourceIdentifier == lists[1].source.sourceIdentifier else {
      throw SyncError("같은 계정의 목록 두 개를 선택해주세요.")
    }
    struct Pair: Decodable {
      let token: String
      let profile: UUID
    }
    let result: Pair = try await service.post(
      "pair", ["code": code.trimmingCharacters(in: .whitespacesAndNewlines)])
    try DeviceStorage.save(
      Connection(
        token: result.token, profile: result.profile, activeList: active, archiveList: archive))
  }

  private func calendars(_ store: EKEventStore, _ active: String, _ archive: String) throws
    -> [EKCalendar]
  {
    guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess,
      active != archive, let a = store.calendar(withIdentifier: active),
      let b = store.calendar(withIdentifier: archive),
      a.allowsContentModifications, b.allowsContentModifications,
      a.allowedEntityTypes.contains(.reminder), b.allowedEntityTypes.contains(.reminder)
    else {
      throw SyncError("미리 알림 권한과 선택한 두 목록을 확인해주세요.")
    }
    return [a, b]
  }

  private struct Entry {
    let reminder: EKReminder
    let marker: Marker
    var observation: Observation {
      Observation(
        id: marker.id, revision: marker.revision, completed: reminder.isCompleted,
        checkedAt: reminder.isCompleted ? originalTimestamp(reminder.completionDate) : "",
        baseDone: marker.baseDone)
    }
  }

  private func scan(_ store: EKEventStore, lists: [EKCalendar], profile: UUID) async throws
    -> [UUID: [Entry]]
  {
    let predicate = store.predicateForReminders(in: lists)
    let reminders: [EKReminder]? = await withCheckedContinuation { continuation in
      store.fetchReminders(matching: predicate) { continuation.resume(returning: $0) }
    }
    guard let reminders else { throw SyncError("목록 전체를 읽지 못했어요. 다음 실행에서 다시 시도해요.") }
    let entries = reminders.compactMap { reminder -> Entry? in
      guard let marker = Marker.read(reminder.notes ?? "", profile: profile) else { return nil }
      return Entry(reminder: reminder, marker: marker)
    }
    return Dictionary(grouping: entries, by: { $0.marker.id })
  }

  func synchronize() async throws -> String {
    guard !running else { throw SyncError("이미 동기화 중이에요.") }
    running = true
    defer { running = false }
    guard let device = try DeviceStorage.connection() else {
      throw SyncError("연결 앱에서 먼저 기기를 연결해주세요.")
    }
    do { return try await synchronize(device) } catch {
      let pending = (try? DeviceStorage.journal(device.profile).checks.count) ?? 0
      if pending > 0 { throw SyncError("전송 확인 대기 \(pending)건 · " + error.localizedDescription) }
      throw error
    }
  }

  private func synchronize(_ device: Connection) async throws -> String {
    let source = EKEventStore()
    let first = try await scan(
      source, lists: calendars(source, device.activeList, device.archiveList),
      profile: device.profile)
    let snapshot = first.mapValues { $0.map(\.observation) }
    let journal = try DeviceStorage.journal(device.profile)
    let batch = journal.reconcile(snapshot.values.flatMap { $0 })
    let attempt = SyncRequest(run: UUID(), items: batch.items, withdrawn: batch.withdrawn)
    // Persist before sending: a missing HTTP response can still mean the server committed.
    try DeviceStorage.save(
      Journal(profile: device.profile, checks: batch.items.filter(\.isCheck) + batch.withdrawn))
    let manifest: Manifest = try await service.post("sync", attempt, token: device.token)
    guard manifest.profile == device.profile, manifest.run == attempt.run else {
      throw SyncError("동기화 응답의 기기 정보를 확인할 수 없어요.")
    }

    let store = EKEventStore()
    let lists = try calendars(store, device.activeList, device.archiveList)
    let latest = try await scan(store, lists: lists, profile: device.profile)
    var applied: [UUID] = []
    for item in manifest.items {
      let entries = latest[item.id] ?? []
      // A check, undo or deletion made during the HTTP request belongs to the next sync.
      guard entries.count <= 1, entries.map(\.observation) == (snapshot[item.id] ?? []) else {
        continue
      }
      if entries.isEmpty && (item.archive || attempt.items.contains(where: { $0.id == item.id })) {
        continue
      }
      let existing = entries.first
      let reminder = existing?.reminder ?? EKReminder(eventStore: store)
      let list = item.archive ? lists[1] : lists[0]
      let oldNotes = reminder.notes ?? ""
      let notes =
        existing.map { oldNotes.replacingCharacters(in: $0.marker.range, with: item.notes) }
        ?? item.notes
      let date = try item.date.map(dueDay)
      if existing == nil || reminder.calendar?.calendarIdentifier != list.calendarIdentifier
        || (reminder.title != item.title && !item.title.isEmpty) || oldNotes != notes
        || !matches(reminder.dueDateComponents, date) || reminder.isCompleted != item.completed
      {
        reminder.calendar = list
        if !item.title.isEmpty { reminder.title = item.title }
        reminder.notes = notes
        reminder.dueDateComponents = date
        if reminder.isCompleted != item.completed { reminder.isCompleted = item.completed }
        try store.save(reminder, commit: false)
      }
      applied.append(item.id)
    }
    for id in manifest.retired {
      let entries = latest[id] ?? []
      guard entries.count == 1, entries.map(\.observation) == snapshot[id],
        let entry = entries.first
      else { continue }
      if entry.reminder.calendar.calendarIdentifier != lists[1].calendarIdentifier
        || entry.reminder.dueDateComponents != nil
      {
        entry.reminder.calendar = lists[1]
        entry.reminder.dueDateComponents = nil
        try store.save(entry.reminder, commit: false)
      }
    }
    try store.commit()
    struct Ack: Encodable {
      let run: UUID
      let materialized: [UUID]
    }
    struct Receipt: Decodable { let ok: Bool }
    let ack: Receipt = try await service.post(
      "ack", Ack(run: attempt.run, materialized: applied), token: device.token)
    guard ack.ok else { throw SyncError("목록 반영 확인을 기다리고 있어요.") }
    try DeviceStorage.save(Journal(profile: device.profile, checks: []))
    let done = manifest.results.filter { $0.result == "applied" }.count
    let duplicates = latest.values.filter { $0.count > 1 }.count
    return "반영 \(done)건 · 확인 필요 \(manifest.pending)건"
      + (duplicates > 0 ? " · 중복 항목 \(duplicates)건" : "")
  }

  private func matches(_ actual: DateComponents?, _ wanted: DateComponents?) -> Bool {
    guard let actual, let wanted else { return actual == nil && wanted == nil }
    return actual.year == wanted.year && actual.month == wanted.month && actual.day == wanted.day
      && actual.hour == nil
  }
}
