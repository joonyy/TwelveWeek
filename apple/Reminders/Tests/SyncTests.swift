import EventKit
import XCTest

@testable import TwelveWeekReminders

final class SyncTests: XCTestCase {
  func testMarkerPreservesPersonalNotesAndIsScopedToOneProfile() throws {
    let profile = UUID()
    let id = UUID()
    let block = "[TwelveWeek \(profile) \(id) 11 0]\n몸\n[/TwelveWeek]"
    let notes = "내 메모\n" + block + "\n끝"
    let marker = try XCTUnwrap(Marker.read(notes, profile: profile))
    XCTAssertEqual(marker.id, id)
    XCTAssertEqual(marker.revision, "11")
    XCTAssertEqual(notes.replacingCharacters(in: marker.range, with: "새 계획"), "내 메모\n새 계획\n끝")
    XCTAssertNil(Marker.read(notes, profile: UUID()))
  }

  @MainActor
  func testPhoneCheckThroughRealAPI() async throws {
    #if targetEnvironment(simulator)
      let base = URL(string: "http://127.0.0.1:41467")!
      struct Fixture: Decodable {
        let code: String
        let token: String
        let weekPath: String
      }
      let data = try await URLSession.shared.data(from: base.appendingPathComponent("fixture")).0
      let fixture = try JSONDecoder().decode(Fixture.self, from: data)
      let store = EKEventStore()
      // The test runner grants permission to the disposable simulator before launch.
      XCTAssertEqual(EKEventStore.authorizationStatus(for: .reminder), .fullAccess)
      let source = try XCTUnwrap(
        store.defaultCalendarForNewReminders()?.source
          ?? store.sources.first(where: { $0.sourceType == .local }))
      func makeList(_ name: String) throws -> EKCalendar {
        let list = EKCalendar(for: .reminder, eventStore: store)
        list.source = source
        list.title = name + " " + UUID().uuidString
        try store.saveCalendar(list, commit: true)
        return list
      }
      let active = try makeList("TW test active")
      let archive = try makeList("TW test archive")
      defer {
        try? store.removeCalendar(active, commit: true)
        try? store.removeCalendar(archive, commit: true)
      }
      let app = ReminderSync(service: Service(base: base.appendingPathComponent("api/reminders")))
      try await app.pair(
        code: fixture.code, active: active.calendarIdentifier, archive: archive.calendarIdentifier)
      _ = try await app.synchronize()
      func read(_ listID: String) async throws -> [EKReminder] {
        store.reset()
        let list = try XCTUnwrap(store.calendar(withIdentifier: listID))
        let found: [EKReminder]? = await withCheckedContinuation { continuation in
          store.fetchReminders(matching: store.predicateForReminders(in: [list])) {
            continuation.resume(returning: $0)
          }
        }
        return try XCTUnwrap(found)
      }
      let initial = try await read(active.calendarIdentifier)
      XCTAssertEqual(initial.count, 2)
      let first = try XCTUnwrap(initial.first(where: { $0.title.hasSuffix("1회차") }))
      XCTAssertEqual(first.dueDateComponents?.day, 9)
      XCTAssertNil(first.dueDateComponents?.hour)
      first.notes = "개인 메모\n" + (first.notes ?? "")
      let at = ISO8601DateFormatter().date(from: "2026-12-09T02:30:00+09:00")!
      first.isCompleted = true
      first.completionDate = at
      try store.save(first, commit: true)
      func control(_ path: String) async throws {
        var req = URLRequest(url: base.appendingPathComponent("fixture/" + path))
        req.httpMethod = "POST"
        let (_, response) = try await URLSession.shared.data(for: req)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
      }
      try await control("drop")
      do {
        _ = try await app.synchronize()
        XCTFail("Expected lost response")
      } catch {}
      let connection = try XCTUnwrap(DeviceStorage.connection())
      XCTAssertEqual(try DeviceStorage.journal(connection.profile).checks.count, 1)
      try await control("advance")
      _ = try await app.synchronize()
      _ = try await app.synchronize()
      let current = try await read(active.calendarIdentifier)
      XCTAssertEqual(current.count, 2)
      let completed = try XCTUnwrap(current.first(where: { $0.isCompleted }))
      XCTAssertEqual(completed.completionDate, at)
      XCTAssertTrue(completed.notes?.hasPrefix("개인 메모\n") == true)
      var req = URLRequest(url: URL(string: fixture.weekPath, relativeTo: base)!)
      req.setValue("Bearer " + fixture.token, forHTTPHeaderField: "Authorization")
      struct Week: Decodable {
        struct Score: Decodable { let score: Double }
        struct State: Decodable {
          struct Item: Decodable {
            let id: String
            let completed: Bool
            let executedAt: String?
          }
          let occurrences: [Item]
        }
        let version: Int
        let state: State
        let score: Score
      }
      func loadWeek() async throws -> Week {
        try JSONDecoder().decode(Week.self, from: try await URLSession.shared.data(for: req).0)
      }
      let week = try await loadWeek()
      XCTAssertEqual(week.version, 3)
      XCTAssertEqual(week.score.score, 50)
      XCTAssertEqual(week.state.occurrences.filter(\.completed).count, 1)
      XCTAssertEqual(week.state.occurrences.first?.executedAt, originalTimestamp(at))
      XCTAssertTrue(try DeviceStorage.journal(connection.profile).checks.isEmpty)

      let firstID = try XCTUnwrap(week.state.occurrences.first?.id)
      let url = try XCTUnwrap(req.url).appendingPathComponent("occurrences").appendingPathComponent(
        firstID)
      func changeWeb(_ operation: String, _ body: [String: Any]) async throws {
        var put = req
        put.url = url.appendingPathComponent(operation)
        put.httpMethod = "PUT"
        put.setValue("application/json", forHTTPHeaderField: "Content-Type")
        put.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (_, response) = try await URLSession.shared.data(for: put)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
      }
      try await changeWeb("completion", ["completed": false, "version": week.version])
      _ = try await app.synchronize()
      let undoneItems = try await read(active.calendarIdentifier)
      let undone = try XCTUnwrap(undoneItems.first(where: { $0.title.hasSuffix("1회차") }))
      XCTAssertFalse(undone.isCompleted)
      let originalID = undone.calendarItemIdentifier
      try await changeWeb(
        "schedule",
        ["version": week.version + 1, "date": "2026-12-10", "time": "09:00", "minutes": 30])
      _ = try await app.synchronize()
      let movedItems = try await read(active.calendarIdentifier)
      let moved = try XCTUnwrap(
        movedItems.first(where: { $0.calendarItemIdentifier == originalID }))
      XCTAssertEqual(moved.dueDateComponents?.day, 10)
      XCTAssertNil(moved.dueDateComponents?.hour)
      XCTAssertTrue(moved.notes?.hasPrefix("개인 메모\n") == true)

      try await changeWeb(
        "schedule",
        ["version": week.version + 2, "date": "2026-12-07", "time": "09:00", "minutes": 30])
      _ = try await app.synchronize()
      let archivedItems = try await read(archive.calendarIdentifier)
      let archived = try XCTUnwrap(archivedItems.first(where: { $0.title.hasSuffix("1회차") }))
      XCTAssertNil(archived.dueDateComponents)
      XCTAssertFalse(archived.isCompleted)
      try await changeWeb(
        "schedule",
        ["version": week.version + 3, "date": "2026-12-10", "time": "09:00", "minutes": 30])
      _ = try await app.synchronize()
      let restored = try await read(active.calendarIdentifier)
      XCTAssertEqual(restored.count, 2)
      let emptyArchive = try await read(archive.calendarIdentifier)
      XCTAssertTrue(emptyArchive.isEmpty)

      // Let EventKit supply the timestamp as it does for a normal check.
      let next = try XCTUnwrap(restored.first(where: { $0.title.hasSuffix("2회차") }))
      let before = Date().addingTimeInterval(-1)
      next.isCompleted = true
      try store.save(next, commit: true)
      let phoneItems = try await read(active.calendarIdentifier)
      let original = try XCTUnwrap(phoneItems.first(where: { $0.title.hasSuffix("2회차") })?.completionDate)
      XCTAssertGreaterThanOrEqual(original, before)
      XCTAssertLessThanOrEqual(original, Date().addingTimeInterval(1))
      _ = try await app.synchronize()
      let checkedAt = originalTimestamp(original)
      let afterCheck = try await loadWeek()
      if let accepted = afterCheck.state.occurrences.last?.executedAt {
        XCTAssertEqual(accepted, checkedAt)
      } else {
        var settings = req
        settings.url = base.appendingPathComponent("api/reminders/settings")
        struct Settings: Decodable {
          struct Review: Decodable { let checked_at: String? }
          let reviews: [Review]
        }
        let (data, _) = try await URLSession.shared.data(for: settings)
        let held = try JSONDecoder().decode(Settings.self, from: data)
        XCTAssertEqual(held.reviews.compactMap(\.checked_at), [checkedAt])
      }
    #else
      throw XCTSkip("Uses disposable simulator lists and a loopback test server")
    #endif
  }
}
