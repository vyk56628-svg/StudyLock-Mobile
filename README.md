# StudyLock Mobile (PWA — Android & iOS)

Phiên bản di động **Privacy-first** chạy trên cả **Android** và **iOS**, đồng bộ cùng ngân hàng **40 câu hỏi mẫu Toán & Tiếng Anh cấp 2 (Lớp 6–9)** với bản Windows Desktop.

## Tính năng
- Hẹn giờ sử dụng **30 / 45 / 60 phút** và nút **Khóa ngay**.
- Màn hình khóa toàn màn hình yêu cầu giải đúng số câu quy định để mở khóa.
- Hỗ trợ cả **trắc nghiệm (A/B/C/D)** và **điền đáp án** kèm giải thích.
- **Chống đoán mò** (tạm nghỉ 10s khi sai 3 câu liên tiếp).
- **Earn Screen Time** (thưởng thời gian sau khi mở khóa), **Daily Limit**, **Streak**, **XP & Cấp độ**.
- **Chế độ Phụ huynh** bảo vệ bằng mã PIN (SHA-256, mặc định **`1234`**): chỉnh cấu hình, thêm/sửa/xóa câu hỏi, nhập/xuất JSON, đặt lại hôm nay, đổi PIN.
- Hoạt động **offline** hoàn toàn nhờ Service Worker (`sw.js`) và lưu dữ liệu cục bộ trên thiết bị (`localStorage`).

## Cách cài lên điện thoại (Add to Home Screen)
1. Đưa thư mục này lên bất kỳ host tĩnh HTTPS nào (GitHub Pages, Netlify, Vercel, Cloudflare Pages).
2. Mở bằng trình duyệt trên điện thoại:
   - **Android (Chrome):** nhấn menu `⋮` → **Cài đặt ứng dụng** / **Thêm vào màn hình chính**.
   - **iPhone (Safari):** nhấn nút **Chia sẻ** → **Thêm vào MH chính**.

## Lưu ý về chặn ứng dụng khác (TikTok, YouTube, Game)
- Bản **PWA** chạy độc lập, toàn màn hình và khóa trong ứng dụng được ngay trên cả Android & iOS.
- Để chặn **các ứng dụng khác ở cấp hệ điều hành**, Android cần ứng dụng native (`.apk`) dùng `AccessibilityService` / `UsageStatsManager`, còn iOS cần `FamilyControls` / `ScreenTime API`.
