import AppIntents
import EventKit
import SwiftUI

struct SyncTwelveWeek: AppIntent {
  static let title: LocalizedStringResource = "12주 동기화"
  static let description = IntentDescription("선택한 두 목록의 실행 회차와 완료 기록을 동기화합니다.")
  static let openAppWhenRun = false
  func perform() async throws -> some IntentResult & ReturnsValue<String> {
    let summary = try await ReminderSync.shared.synchronize()
    return .result(value: summary)
  }
}

struct TwelveWeekShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: SyncTwelveWeek(), phrases: ["\(.applicationName) 동기화"], shortTitle: "12주 동기화",
      systemImageName: "checklist")
  }
}

@main
struct TwelveWeekRemindersApp: App {
  var body: some Scene { WindowGroup { ConnectionView() } }
}

struct ConnectionView: View {
  @State private var code = ""
  @State private var active = ""
  @State private var archive = ""
  @State private var lists: [EKCalendar] = []
  @State private var message = ""
  @State private var connected = false
  @State private var busy = false

  var body: some View {
    NavigationStack {
      Form {
        if connected {
          Section("현재 연결") {
            Button("지금 동기화") {
              perform { message = try await ReminderSync.shared.synchronize() }
            }
          }
        }
        Section(connected ? "기기 다시 연결" : "기기 연결") {
          Text("미리 알림에서 같은 개인 계정에 ‘12주’와 ‘12주 보관’ 목록을 만든 뒤 선택하세요.")
          Button("미리 알림 목록 불러오기") {
            perform {
              lists = try await ReminderSync.shared.availableLists()
              if active.isEmpty { active = uniqueList("12주") }
              if archive.isEmpty { archive = uniqueList("12주 보관") }
            }
          }
          if !lists.isEmpty {
            ForEach([true, false], id: \.self) { isActive in
              Picker(isActive ? "실행 목록" : "보관 목록", selection: isActive ? $active : $archive) {
                Text("선택").tag("")
                ForEach(lists, id: \.calendarIdentifier) { list in
                  Text("\(list.title) (\(list.source.title))").tag(list.calendarIdentifier)
                }
              }
            }
          }
          SecureField("웹 계정 설정의 1회용 코드", text: $code)
          Button("연결") {
            perform {
              try await ReminderSync.shared.pair(code: code, active: active, archive: archive)
              connected = true
              code = ""
              message = try await ReminderSync.shared.synchronize()
            }
          }.disabled(active.isEmpty || archive.isEmpty || active == archive || code.count != 16)
        }
        if !message.isEmpty { Section { Text(message) } }
      }
      .disabled(busy)
      .navigationTitle("12주 미리 알림")
      .onAppear {
        do {
          if let device = try DeviceStorage.connection() {
            active = device.activeList
            archive = device.archiveList
            connected = true
          }
        } catch { message = error.localizedDescription }
      }
    }
  }

  private func uniqueList(_ title: String) -> String {
    let matches = lists.filter { $0.title == title }
    return matches.count == 1 ? matches[0].calendarIdentifier : ""
  }
  private func perform(_ job: @escaping @MainActor () async throws -> Void) {
    busy = true
    message = ""
    Task { @MainActor in
      defer { busy = false }
      do { try await job() } catch { message = error.localizedDescription }
    }
  }
}
