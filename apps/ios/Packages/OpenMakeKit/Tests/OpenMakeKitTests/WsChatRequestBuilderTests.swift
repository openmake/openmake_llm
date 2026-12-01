// WsChatRequest.chat 빌더 — 채팅 모드는 modes 로만 보낸다
import XCTest
@testable import OpenMakeKit

final class WsChatRequestBuilderTests: XCTestCase {
    private func encodedObject(_ request: WsChatRequest) throws -> [String: Any] {
        let data = try JSONEncoder().encode(request)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    func testModesAreSentAsIs() throws {
        let json = try encodedObject(WsChatRequest.chat(message: "m", modes: ["discussion": true]))
        XCTAssertEqual(json["modes"] as? [String: Bool], ["discussion": true])
    }

    func testNilModesOmitsModesKey() throws {
        let json = try encodedObject(WsChatRequest.chat(message: "m"))
        XCTAssertNil(json["modes"])
    }
}
