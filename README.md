# h2dev_flow — Bulk Image cho Google Flow

> **CÁCH HOẠT ĐỘNG (bản chính thức):** Tool dùng **chrome.debugger** để gõ chữ thật vào ô prompt của Flow (ô Slate.js chỉ nhận input thật). Vì vậy:
> 1. **Phải ĐÓNG DevTools (F12)** trên tab Flow khi chạy — DevTools chiếm mất kênh debugger.
> 2. Khi chạy, Chrome hiện thanh vàng **"h2dev_flow đang gỡ lỗi trình duyệt này"** — **để yên, đừng bấm Hủy**.
>
> Quy trình: dán prompt (mỗi dòng 1 cái) → Bắt đầu → tool tự gõ + Enter + chờ ảnh xong → tự tải về `Downloads/[thư mục]/` → prompt tiếp theo.

---


Extension Chrome (mã nguồn mở, miễn phí) giúp nạp hàng loạt prompt và **tự động sinh ảnh trên Google Flow**, rồi tự tải về máy. Đây là bản khung để bạn dùng và phát cho cộng đồng.

> ⚠️ **Lưu ý:** Extension điều khiển giao diện web của Google Flow (không dùng API). Nếu Google đổi giao diện, một vài chỗ có thể cần chỉnh lại (xem mục **Sửa khi hỏng**). Việc tự động hoá có thể trái Điều khoản của Google — dùng vừa phải, để delay hợp lý.

---

## 1. Cài đặt (chế độ nhà phát triển — miễn phí, không cần $5)

1. Tải cả thư mục này về máy, giải nén.
2. Mở Chrome, vào `chrome://extensions`.
3. Bật **Chế độ nhà phát triển** (góc trên bên phải).
4. Bấm **Tải tiện ích đã giải nén** → chọn thư mục `h2dev_flow`.
5. Icon ⚡ xuất hiện trên thanh công cụ. Xong.

> Mỗi khi sửa code, quay lại `chrome://extensions` bấm nút **tải lại** (↻) trên thẻ extension.

---

## 2. Cách dùng

Mở một dự án trên **Google Flow**, rồi bấm biểu tượng ⚡ để mở bảng điều khiển bên. Giữ bảng mở trong khi chạy. Bấm **Dừng** nếu cần ngừng hàng đợi.

### Tạo tự động từ kịch bản gốc

1. Dán câu chuyện vào ô **Kịch bản**.
2. Bấm **Tạo tự động**.

Tiện ích lập kế hoạch cảnh từ kịch bản và tải ảnh, video từ Flow. Ảnh tham chiếu tự tạo được lưu trong thư mục con `refs`. Khi bạn chỉ nhập văn bản gốc, tiện ích lưu thêm kế hoạch `.md` trong thư mục tải xuống để dùng lại.

Cảnh `[IMAGE]` tải một ảnh. Cảnh `[VIDEO - Image-to-Video]` tạo ảnh tĩnh, dùng ảnh đó làm khung hình đầu, rồi tải cả ảnh và video. Hàng đợi hiển thị tiến độ từng lượt tạo. Mốc thời gian trong tên tệp giúp ghép cảnh trên timeline.

Mặc định, tiện ích dùng Gemini Nano trên máy để lập kế hoạch từ văn bản tự do. Lần đầu Chrome có thể cần tải mô hình. Panel hiển thị tiến độ tải và có nút **Dừng kịch bản** trong lúc chờ. [Yêu cầu của Chrome](https://developer.chrome.com/docs/ai/prompt-api)

### Lập kế hoạch bằng Gemini API

Chọn **Gemini API (dùng key)** trong **Chế độ lập kế hoạch**, dán key vào bảng điều khiển rồi bấm **Tạo tự động**. Key được giữ trong bảng điều khiển đang mở. [Tạo key trong Google AI Studio](https://aistudio.google.com/apikey)

Trong chế độ này, kịch bản, phần SOP dùng để lập cảnh và tên ảnh tham chiếu được gửi tới Gemini. Lượt gọi sử dụng hạn mức của dự án API. Google Flow tiếp tục tạo ảnh và video theo kế hoạch. [Tài liệu về Gemini API key](https://ai.google.dev/gemini-api/docs/api-key)

Extension dùng Gemini 3.5 Flash-Lite để lập kế hoạch. Khi Google trả HTTP 503, extension thử một lần với Gemini 3.8 Flash.

### Dùng Markdown hoặc ảnh có sẵn

- Mở **Dùng Markdown hoặc ảnh có sẵn** để chọn SOP riêng hoặc kịch bản đã chia cảnh. Với tệp chỉ chứa SOP, dán nội dung vào ô **Kịch bản** hoặc thêm mục `## Câu chuyện` trong tệp. Tiện ích tự tạo ảnh tham chiếu khi bạn để trống ô chọn ảnh.
- Dùng [mẫu kịch bản](story-template.md) hoặc các khối prompt có mốc thời gian của SOP. Khai báo ảnh đã chọn bằng tên tệp, chẳng hạn `![Linh](Linh.png)`. Ghi `[ref 1: Tên ảnh]` hoặc `![Linh](flow:Tên ảnh)` để dùng ảnh trong thư viện Flow.
- Tiện ích tải ảnh PNG, JPEG hoặc WebP lên dự án Flow khi cảnh cần dùng. Nếu Flow hiện yêu cầu xác nhận tải ảnh lần đầu, hoàn thành bước xác nhận trên trang để tiếp tục.

### Chạy danh sách prompt thủ công

Trong **Danh sách prompt**, bấm **Thêm prompt** để dán nội dung hoặc **Upload prompt** để nhập tệp `.txt`. Đặt thư mục tải xuống và thời gian nghỉ nếu cần, rồi bấm **Bắt đầu**. Tiện ích gửi từng prompt đến Flow và tải kết quả về.

---

## 3. Sửa khi hỏng (quan trọng nhất)

Vì tool bám vào giao diện Flow, khi Google cập nhật thì 2 thứ hay hỏng: **tìm ô prompt** và **tìm nút tạo**. Cách sửa:

1. Mở Google Flow, bấm **F12** (DevTools).
2. Bấm biểu tượng mũi tên chọn phần tử (góc trên trái DevTools), rồi click vào **ô nhập prompt** trên trang.
3. Chuột phải dòng HTML được tô sáng → **Copy → Copy selector**.
4. Mở file `content.js`, dán vào dòng:
   ```js
   promptSelector: "DÁN_VÀO_ĐÂY",
   ```
5. Làm tương tự với **nút tạo ảnh** → dán vào `generateSelector`.
6. Lưu file, vào `chrome://extensions` bấm tải lại extension.

Các tham số khác trong khối `CONFIG` ở đầu `content.js` bạn cũng có thể chỉnh:
- `submitWithEnter`: nếu Flow gửi bằng phím Enter thay vì nút bấm → đổi `true`.
- `maxWaitMs`: thời gian chờ tối đa cho mỗi ảnh (mặc định 4 phút).
- `minImageSize`: ngưỡng pixel để phân biệt ảnh kết quả với icon nhỏ.

> Mẹo: mở **Console** trong DevTools khi chạy để xem log `[Flow Batch]` báo nó tìm thấy gì.

---

## 4. Giới hạn đã biết (bản v1)

- **Ảnh blob:** Phần lớn ảnh Flow là link `https` tải thẳng được. Nếu ảnh ở dạng `blob:` mà bị chặn CORS, tải có thể lỗi — khi đó cần xử lý thêm.
- **Cách canh "xong":** Tool coi là xong khi có *ảnh mới xuất hiện*. Nếu bạn để sẵn nhiều ảnh cũ giống hệt, hoặc Flow load chậm, có thể nhầm. Tăng `settleMs`/`maxWaitMs` nếu cần.
- Chỉ chạy khi **một** tab Flow đang mở. Mở nhiều tab Flow thì nó lấy tab đầu tiên.

---

## 5. Đổi thương hiệu (rebrand cho cộng đồng bạn)

- Đổi tên + mô tả trong `manifest.json` (`name`, `description`).
- Thay 3 file icon trong thư mục `icons/`.
- Đổi tiêu đề "h2dev_flow" trong `sidepanel.html` và màu trong `sidepanel.css` (sửa biến `--accent`).

---

## 6. Phát hành cho cộng đồng

**Cách miễn phí 100%:** Nén thư mục thành `.zip` hoặc đẩy lên **GitHub**, ae tự "Tải tiện ích đã giải nén" như mục 1. Nhược điểm: không tự cập nhật, có cảnh báo chế độ dev.

**Lên Chrome Web Store (gọn hơn, tự cập nhật):** Trả **$5 một lần** đăng ký tài khoản nhà phát triển tại `chrome.google.com/webstore/devconsole`, rồi tải file `.zip` lên. Không phí theo người dùng. Lưu ý: extension tự động hoá Google Labs đôi khi bị kiểm duyệt/gỡ — chuẩn bị phương án dự phòng qua GitHub.

---

## Cấu trúc file

```
h2dev_flow/
├── manifest.json      # khai báo extension
├── background.js      # mở side panel khi bấm icon
├── content.js         # CON BOT: điều khiển trang Flow  ← sửa ở đây khi hỏng
├── sidepanel.html     # giao diện
├── sidepanel.css      # màu sắc
├── sidepanel.js       # điều phối hàng đợi + tải ảnh
└── icons/             # icon 16/48/128
```
