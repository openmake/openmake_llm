// 사진 보관함에서 고른 사진 → 채팅 요청 images[] 의 data URL.
// 아이폰 사진은 기본이 HEIC 인데 서버는 PNG·JPEG·GIF·WEBP 만 메시지 이미지로 저장한다(225) — 원본을 그대로 보내면
// 다시 연 대화·웹에서 사진이 사라졌다. 서버가 받는 형식이면 그대로, 아니면 방향을 바로잡아 JPEG 로 바꾼다
// (카메라 촬영과 같은 긴 변 1568·품질 0.8).
import UIKit
import OpenMakeKit

enum PhotoAttachmentEncoder {
    static let maxDimension: CGFloat = 1568
    static let jpegQuality: CGFloat = 0.8

    /// 바꾸지 못하면(이미지로 읽지 못함) nil
    static func dataURL(for data: Data) -> String? {
        if let mime = DataURL.serverRasterMimeType(of: data) {
            return DataURL.encode(data, mimeType: mime)
        }
        guard let image = UIImage(data: data),
              let jpeg = normalized(image).jpegData(compressionQuality: jpegQuality) else { return nil }
        return DataURL.encode(jpeg, mimeType: "image/jpeg")
    }

    /// 다시 그려 방향 정보(EXIF)를 픽셀에 반영한다 — 모델·서버가 방향 태그를 읽지 않아도 바로 선 사진이 되게
    private static func normalized(_ image: UIImage) -> UIImage {
        let longest = max(image.size.width, image.size.height)
        let scale = longest > maxDimension ? maxDimension / longest : 1
        let size = CGSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
    }
}
