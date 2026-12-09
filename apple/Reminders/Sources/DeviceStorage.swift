import Foundation
import Security

enum DeviceStorage {
  private static let key: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "TwelveWeek.Reminders",
    kSecAttrAccount as String: "paired-device",
  ]

  static func connection() throws -> Connection? {
    var query = key
    query[kSecReturnData as String] = true
    var data: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &data)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let value = data as? Data else {
      throw SyncError("기기 잠금을 해제한 뒤 연결 정보를 확인해주세요.")
    }
    return try JSONDecoder().decode(Connection.self, from: value)
  }

  static func save(_ connection: Connection) throws {
    let values: [String: Any] = [
      kSecValueData as String: try JSONEncoder().encode(connection),
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    var status = SecItemUpdate(key as CFDictionary, values as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(key.merging(values) { _, new in new } as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw SyncError("키체인에 기기 연결을 저장하지 못했어요.") }
  }

  private static func journalURL(_ profile: UUID) throws -> URL {
    let manager = FileManager.default
    var dir = try manager.url(
      for: .applicationSupportDirectory, in: .userDomainMask,
      appropriateFor: nil, create: true
    ).appendingPathComponent("TwelveWeekReminders", isDirectory: true)
    try manager.createDirectory(at: dir, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try dir.setResourceValues(values)
    return dir.appendingPathComponent(profile.uuidString + ".json")
  }

  static func journal(_ profile: UUID) throws -> Journal {
    let url = try journalURL(profile)
    guard FileManager.default.fileExists(atPath: url.path) else {
      return Journal(profile: profile, checks: [])
    }
    return try JSONDecoder().decode(Journal.self, from: Data(contentsOf: url))
  }

  static func save(_ journal: Journal) throws {
    try JSONEncoder().encode(journal).write(
      to: journalURL(journal.profile),
      options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
}
