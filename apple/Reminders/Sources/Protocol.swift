import Foundation

struct Connection: Codable {
  let token: String
  let profile: UUID
  let activeList: String
  let archiveList: String
}

struct Observation: Codable, Equatable {
  let id: UUID
  let revision: String
  let completed: Bool
  let checkedAt: String
  let baseDone: Bool
  var isCheck: Bool { completed && !baseDone }
}

struct PlanItem: Codable {
  let id: UUID
  let revision: String
  let title: String
  let date: String?
  let notes: String
  let archive: Bool
  let completed: Bool
}

struct SyncRequest: Codable {
  let run: UUID
  let items: [Observation]
  let withdrawn: [Observation]
}

struct Manifest: Codable {
  struct Result: Codable {
    let id: UUID
    let result: String
  }
  let run: UUID
  let profile: UUID
  let items: [PlanItem]
  let results: [Result]
  let retired: [UUID]
  let pending: Int
}

struct SyncError: LocalizedError {
  let message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}

struct Marker {
  let id: UUID
  let revision: String
  let baseDone: Bool
  let range: Range<String.Index>

  static func read(_ notes: String, profile: UUID) -> Self? {
    let pattern =
      #"(?m)^\[TwelveWeek "# + profile.uuidString.lowercased()
      + #" ([0-9a-fA-F-]{36}) ([1-9][0-9]*) ([01])\]\n[\s\S]*?^\[/TwelveWeek\]$"#
    guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
      let hit = regex.firstMatch(in: notes, range: NSRange(notes.startIndex..., in: notes)),
      let full = Range(hit.range, in: notes),
      let idRange = Range(hit.range(at: 1), in: notes),
      let id = UUID(uuidString: String(notes[idRange])),
      let revision = Range(hit.range(at: 2), in: notes),
      let done = Range(hit.range(at: 3), in: notes)
    else { return nil }
    return Self(
      id: id, revision: String(notes[revision]), baseDone: notes[done] == "1", range: full)
  }
}

// EventKit exposes both incomplete and completed reminders through the same predicate.
func originalTimestamp(_ date: Date?) -> String {
  guard let date else { return "" }
  let format = ISO8601DateFormatter()
  format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return format.string(from: date)
}

func dueDay(_ value: String) throws -> DateComponents {
  let parts = value.split(separator: "-").compactMap { Int($0) }
  guard parts.count == 3, (1...12).contains(parts[1]), (1...31).contains(parts[2]) else {
    throw SyncError("서버의 날짜 형식을 확인해주세요.")
  }
  return DateComponents(year: parts[0], month: parts[1], day: parts[2])
}

struct Journal: Codable {
  let profile: UUID
  let checks: [Observation]

  // If a sent check was unchecked locally, consult its receipt without reapplying it.
  func reconcile(_ scan: [Observation]) -> (items: [Observation], withdrawn: [Observation]) {
    var items = scan
    var withdrawn: [Observation] = []
    for old in checks where !scan.contains(old) {
      if scan.contains(where: { $0.id == old.id }) {
        withdrawn.append(old)
      } else {
        items.append(old)
      }
    }
    return (items, withdrawn)
  }
}
