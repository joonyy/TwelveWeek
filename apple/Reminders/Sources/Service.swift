import Foundation

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

struct Service {
  private let base: URL
  private let session: URLSession

  init(base: URL = URL(string: "https://twelveweek-joonyy-api.onrender.com/api/reminders/")!) {
    self.base = base
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 15
    config.timeoutIntervalForResource = 25
    session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
  }

  func post<Body: Encodable, Reply: Decodable>(_ route: String, _ body: Body, token: String? = nil)
    async throws -> Reply
  {
    var request = URLRequest(url: base.appendingPathComponent(route))
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
    request.httpBody = try JSONEncoder().encode(body)
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
      let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      throw SyncError(message?["error"] as? String ?? "서버 전송 대기 중이에요. 다음 동기화에서 다시 시도해요.")
    }
    return try JSONDecoder().decode(Reply.self, from: data)
  }
}
