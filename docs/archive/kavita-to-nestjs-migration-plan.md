> **ARCHIVED (Historical Reference Only — 2026-12-29)**
> This document is the original execution plan used to port Kavita v0.9.2.2 to NestJS (server-nest/). It is preserved strictly for historical context and may not reflect subsequent architecture or feature changes.
> See current documentation at [../README.md](../README.md).
# KAVITA → NESTJS — MASTER MIGRATION PLAN

> **Đối tượng thực thi:** Antigravity (Coder & Executor).
> **Vai trò của tài liệu:** Kế hoạch kỹ thuật và nghiệm thu để port toàn bộ backend Kavita từ ASP.NET Core/C# sang NestJS/TypeScript; không phải tài liệu cài đặt Kavita và không phải kết quả triển khai.
> **Ngày lập:** 2026-12-29.
> **Tài liệu đồng hành:** `PROJECT_CONTEXT.md` ở root repository. Đọc tài liệu đó trước hoặc cùng plan này để onboarding.
> **Trạng thái:** READY FOR BASELINE DISCOVERY; chưa thực thi bất kỳ phase nào. Bản Kavita tham chiếu trong context là v0.9.2 và nhánh develop công khai; **commit thực tế sẽ do Antigravity xác định ở P00**.

---

## 0. Executive summary và mục tiêu cuối cùng

### 0.1. Mục tiêu

Xây dựng một manga/digital-library server riêng bằng NestJS có khả năng thay thế backend Kavita ở mức chức năng, không cần chạy ASP.NET Core trong runtime production cuối cùng. Sử dụng repository Kavita được clone làm **behavior reference** và nguồn đối chiếu trong quá trình port.

Không dịch C# sang TypeScript theo kiểu từng dòng. Giữ các hành vi quan sát được, contract, quy tắc nghiệp vụ và tính nhất quán dữ liệu; tổ chức lại implementation theo kiến trúc tự nhiên của NestJS.

Kết quả cuối gồm:
- Backend NestJS chạy độc lập, quản lý thư viện và nội dung trên filesystem.
- Web UI Angular hiện có được giữ lại trong giai đoạn port để giảm phạm vi và làm client kiểm chứng. Các thay đổi frontend chỉ giới hạn ở compatibility/integration thực sự cần thiết.
- REST API, media endpoints, auth, events và giao thức tích hợp có parity theo commit baseline đã chốt.
- Các luồng đọc manga, comic, webtoon, ebook, PDF, library scanner, metadata, user/admin, tiến độ đọc, collections, reading lists, background jobs, backup, integrations và các capability khác được phát hiện ở upstream.
- Có cách cài đặt, cấu hình, backup/restore, kiểm thử, theo dõi lỗi và rollout có thể lặp lại.
- Có importer/migration path an toàn cho dữ liệu Kavita cũ nếu có dữ liệu cần chuyển; không đổi trực tiếp schema upstream.
- Là nền tảng để tích hợp Kannimy sau khi hoàn thành port, không trộn pipeline AI vào reader server.

### 0.2. Điều KHÔNG được gọi là hoàn thành toàn bộ

- Chỉ tạo project NestJS + CRUD manga + trả ảnh.
- Chỉ chuyển các controller theo OpenAPI nhưng nghiệp vụ bên dưới là mock/placeholder.
- Chỉ giữ các trang UI chính mà bỏ các reader modes, permission, parser, jobs hay tích hợp đã tồn tại.
- Tạo route trả HTTP 200/empty response để che lỗi client.
- Dùng upstream Kavita làm proxy/backend thực thi nghiệp vụ cuối cùng rồi gọi đó là backend NestJS.
- Báo pass do build hoặc unit test pass trong khi contract hoặc UI/reader chưa được đối chiếu.
- Vô hiệu hóa login, checks, lỗi, metadata locks hoặc external integration để test dễ pass.
- Gắn nhãn "full parity" cho tính năng chưa verify hoặc ngoại lệ chưa được chủ dự án đồng ý.

### 0.3. Định nghĩa mức parity

| Mức | Nội dung | Yêu cầu |
|---|---|---|
| Functional parity | Các tác vụ người dùng có thể làm ở upstream được thực hiện trong ứng dụng mới | Bắt buộc cho toàn bộ phần trong phạm vi |
| API parity | Client nhận đúng method, URL, query/body, schema, auth, mã lỗi, header, binary semantics | Bắt buộc cho API đã phát hiện ở baseline, trừ ngoại lệ rõ ràng được duyệt |
| Behavioral parity | Scanner, grouping, sorting, locks, progress, access control, job state và side effects tương đương | Bắt buộc |
| UI compatibility | Angular UI hoạt động trọn vẹn với backend mới | Bắt buộc; không yêu cầu viết lại Angular bằng NestJS |
| Wire-protocol parity | SignalR/OPDS/sync protocol được client tương ứng sử dụng đúng | Bắt buộc nếu cam kết tương thích client không thay đổi; trường hợp đổi transport phải được đồng ý và kiểm thử toàn bộ client phạm vi |
| Data migration | Import state cũ có thể kiểm chứng, không mất dữ liệu nằm trong phạm vi | Bắt buộc có phương án và test; không tự chạy trên data thật |
| Implementation parity | Dùng chính class, CRUD/SQL, internal scheduler, filesystem layout như C# | Không bắt buộc, miễn contract/hành vi và dữ liệu cần thiết được bảo toàn |
| Performance parity | Không suy giảm đáng kể trong workload đã đo, không gây mất ổn định | Phải benchmark cùng môi trường; ngưỡng đề xuất ở phần NFR |

Một tính năng tích hợp dịch vụ bên ngoài chỉ có thể được công nhận end-to-end nếu đã xác minh contract và thực thi với môi trường/credential hợp lệ. Không tạo fake license, bypass premium, hoặc mô phỏng thành công giả. Nếu không có quyền truy cập dịch vụ, ghi rõ BLOCKED_EXTERNAL/độ bao phủ và xin quyết định về phạm vi. Việc hoàn thành core open-source không tự động chứng minh parity của dịch vụ SaaS bên ngoài.

---

## 1. Operating model cho Antigravity

1. Chỉ thực thi khi chủ dự án yêu cầu bắt đầu plan. Không sửa code trong lượt chỉ onboarding.
2. Đọc `PROJECT_CONTEXT.md`; không cần quét toàn repo để lấy bối cảnh chung. Tuy nhiên, **full port đòi hỏi đọc đủ source liên quan** theo từng capability. Không hứa dịch code chưa đọc.
3. P00 pin baseline, dựng oracle và sinh inventory từ manifest/OpenAPI/source entry points. Các phase sau chỉ đọc module, dependency, DTO và test tương ứng; tránh scan lại cả repo mỗi phase.
4. Plan này là trình tự thực thi có dependency. Có thể song song hóa task độc lập nếu tool và người dùng cho phép, nhưng không bỏ điều kiện nghiệm thu.
5. Không cần xin duyệt mỗi task nhỏ. Tiếp tục sang phase kế tiếp khi gate pass, ngoại trừ quyết định biến đổi phạm vi/contract/license, migration data thật, credentials hoặc blocker ảnh hưởng toàn dự án.
6. Giữ phạm vi kỹ thuật tối giản: không tự phát triển framework DI, ORM, microservice platform, event sourcing, CQRS hoặc hệ thống plugin mới nếu upstream/task không cần.
7. Mọi thay đổi lớn phải có test và evidence. Lỗi upstream xác nhận được thì ghi nhận, không sửa lặng lẽ nếu làm thay đổi behavior; lỗi bảo mật không được tái tạo để đạt parity.
8. Không hardcode path máy người dùng, token, mật khẩu, remote URL private, library thật hoặc dữ liệu truyện có bản quyền trong fixture/repo.
9. Không dựa vào một công cụ phân tích AI-generated để quyết định contract. Source của commit baseline, OpenAPI và hành vi runtime kiểm chứng là oracle.
10. Không xóa hoặc sửa nguồn C# reference để ép test pass. Không chỉnh expected snapshots để che regression; mọi golden update phải có căn cứ từ baseline/đề xuất đã duyệt.

### 1.1. Hồ sơ theo dõi tối thiểu (không tạo hệ thống quản trị rườm rà)

Tạo/duy trì trong repo target:
- `docs/PORT_STATUS.md`: baseline ref/SHA, quyết định kỹ thuật thật, phase/gate status, blocker, test evidence và các khác biệt được chấp nhận.
- `contracts/upstream/openapi.json`: bản sao bất biến của spec từ baseline cùng checksum và thông tin commit.
- `contracts/upstream/parity-manifest.json`: inventory có thể kiểm tra tự động, được sinh từ API spec + capability registry/protocol discovery. Mọi endpoint/capability có đúng một owner/task, tránh đánh dấu omit ngầm.
- Các test và fixture đi cùng source; kết quả lưu trong CI artifacts hoặc file log theo quy ước repo. Không giữ log bí mật, dump DB thật hoặc output khổng lồ trong Git.

Có thể gộp quyết định, risk và journal trong PORT_STATUS.md; không cần tạo một file mới cho mỗi rule/task. Nếu repo đã có quy ước tổ chức docs hoặc task journal, tái sử dụng nó thay vì tạo trùng.

### 1.2. Trạng thái inventory

Dùng các trạng thái đơn giản:
- `UNMAPPED`: phát hiện feature/operation nhưng chưa chỉ định task.
- `PLANNED`: đã có phase/owner, chưa implement.
- `IMPLEMENTED`: code tồn tại, chưa đủ parity evidence.
- `VERIFIED`: test đối chiếu + acceptance pass, evidence reference.
- `BLOCKED`: thiếu dependency/credential, oracle hoặc quyết định.
- `APPROVED_EXCEPTION`: có quyết định cụ thể của chủ dự án về phần không cần parity, ghi lý do, ảnh hưởng và cách thay thế.

Không lấy `IMPLEMENTED` làm `VERIFIED`. Từng gate chỉ pass khi các mục thuộc gate đạt VERIFIED hoặc có ngoại lệ đã duyệt. Gate cuối kiểm tra không còn UNMAPPED, PLANNED, IMPLEMENTED, BLOCKED trong phạm vi.

---

## 2. Phạm vi, giả định và quyết định kỹ thuật

### 2.1. Yêu cầu đã có

- Chuyển toàn bộ Kavita sang NestJS để dùng làm server riêng.
- Antigravity là người thực thi; tài liệu này là kế hoạch triển khai.
- Bối cảnh: server lưu trữ/quản lý truyện và metadata, phục vụ web reader; có khả năng tích hợp với Kannimy (Python) trong tương lai.
- Chủ dự án chưa yêu cầu viết lại frontend bằng React/Vue hoặc thay đổi UX. "Chuyển toàn bộ sang NestJS" được hiểu ở đây là **port backend C#/.NET hoàn chỉnh, tiếp tục serve frontend**. NestJS không thay thế framework frontend Angular.

### 2.2. Defaults của plan (quyết định thiết kế do người lập plan đề xuất)

| ID | Quyết định | Lý do / điều kiện |
|---|---|---|
| D01 | NestJS + TypeScript strict | Framework đích đã được chủ dự án chọn |
| D02 | Node.js 24 LTS làm mặc định ban đầu; pin patch cụ thể tại P00 | Node 24 và 26 đều là LTS tại ngày lập. Ưu tiên 24 nếu phù hợp native dependencies và Angular; được đổi sang LTS còn hỗ trợ sau compatibility spike |
| D03 | NestJS stable, npm + lockfile cho target backend | Dùng bản stable tương thích Node; không trộn package manager/lockfile. Giữ package manager/lockfile của Angular upstream |
| D04 | Express adapter của NestJS | Mặc định ổn định về ecosystem middleware, upload/download và Node HTTP; không cần Fastify/NodeAdapter trước khi có benchmark |
| D05 | Modular monolith, worker process riêng khi chạy job nặng | Giữ business modules một codebase, giảm phân tán; không chia thành microservices |
| D06 | TypeORM + SQLite (better-sqlite3 nếu spike pass native/concurrency), database riêng | Gần EF Core/SQLite của upstream; dễ self-host; không đụng file DB cũ. PostgreSQL chưa đưa vào scope core |
| D07 | Filesystem-backed media storage, persistent local state | Tương thích nhu cầu hiện tại và upstream, không bắt buộc object storage/CDN |
| D08 | Sharp/libvips + format adapters | Tương đồng native image stack; verify chất lượng output, orientation, metadata, image limits; không giả định thay thế hoàn toàn mọi xử lý PDF/EPUB/archive |
| D09 | Durable background job queue: đề xuất BullMQ + Redis (một service trong Compose), `@nestjs/schedule` cho scheduler | Có retry, job lifecycle, concurrency. Chốt tại P00 sau xem scheduler upstream và requirements về durability; không tạo thêm queue engine tự viết nếu BullMQ đáp ứng |
| D10 | REST + OpenAPI compatibility layer, auth và event contracts | Giữ client contract upstream; internal code/entity không buộc trùng wire representation |
| D11 | Giữ Angular Web UI của commit baseline | Hạn chế phạm vi, chứng minh backend parity; chỉ thay adapter/branding/config cần thiết có ghi nhận |
| D12 | Docker Compose là deployment nghiệm thu ưu tiên; hỗ trợ chạy Node native/development | Không ngầm cam kết port toàn bộ pipeline native single-file .NET; xác minh nhu cầu native distributions ở P00 |
| D13 | Upstream clone bất biến, target nằm trong workspace/repo riêng/tách thư mục | Có thể chạy song song, tránh làm hỏng oracle, rollback đơn giản |
| D14 | Không tích hợp crawl/OCR/LLM/translation vào server trong parity phases | Kannimy là producer độc lập; server qua storage/API |
| D15 | Duy trì GPL-3.0 và attribution của phần source port/reuse theo nghĩa vụ áp dụng | Đổi ngôn ngữ không tự gỡ nghĩa vụ GPL; không tự đặt license proprietary hoặc xóa notice |
| D16 | Không triển khai guest access, sidecar JSON hoặc upload ingestion mới trong parity phase | Tính năng riêng sau parity, tránh làm sai khác upstream |

D02–D16 là defaults của kế hoạch này, không phải yêu cầu người dùng đã nói cụ thể. P00 kiểm tra feasibility và ghi kết quả trong PORT_STATUS. Nếu cần đổi công nghệ mà ảnh hưởng compatibility hoặc deployment rõ rệt, ghi lý do và xin quyết định; không âm thầm đổi mục tiêu.

### 2.3. Phạm vi bắt buộc và các ranh giới

**Core full upstream scope**: mọi user-facing/backend capability open-source trong checkout được pin, kể cả sách/PDF/EPUB nếu baseline có, không chỉ manga-first. Có thể tổ chức theo milestone manga-first nhưng không kết thúc project tại đó.

**Tích hợp external/premium**: xác định rõ local glue, outbound contracts, credential và phần chạy trên dịch vụ không nằm trong repo. Port phần local phù hợp; validate adapter có quyền, mock chỉ dùng trong test. Giữ behavior disabled/not configured khi không có provider. Không làm giả premium entitlement hoặc sao chép dịch vụ remote không có source/access. Nếu external capability cần quyền mà chưa có, đánh dấu blocker; chỉ gọi parity với giới hạn rõ ràng khi được người dùng đồng ý.

**Optional extensions sau parity**: JSON metadata sidecar, authenticated upload, pipeline publish từ Kannimy, public guest mode, frontend mới, storage S3/CDN, PostgreSQL. Chúng không tự động là scope của việc port.

---

## 3. Kiến trúc đích và tổ chức code

### 3.1. Sơ đồ runtime

```mermaid
flowchart TD
  B[Browser / external reader]
  U[Angular Web UI]
  H[NestJS HTTP host / Express]
  C[Compatibility controllers / DTO]
  A[Auth and authorization]
  S[Domain/application services]
  F[(Media roots)]
  DB[(SQLite catalog and state)]
  Q[(Durable queue)]
  W[NestJS worker process]
  I[Format adapters / image processing]
  E[Realtime transport adapter]
  X[Optional external providers]
  B --> U
  B --> H
  U --> H
  H --> C
  C --> A
  A --> S
  S --> DB
  S --> F
  S --> I
  S --> Q
  Q --> W
  W --> I
  W --> DB
  W --> F
  W --> E
  S --> E
  E --> U
  S -. optional .-> X
```

- Web host phục vụ HTTP, auth, routes, phân phối media và SPA. Worker dùng chung code modules/domain nhưng bootstrap riêng, không tạo HTTP server nếu không cần.
- Database là nguồn chính cho catalog, user state và durable domain state. Queue không thay thế database, không lưu blob ảnh hoặc secrets trong job payload.
- Storage adapter lookup theo ID/canonical path, không để controller đọc path arbitrary từ request.
- Background job emit event sau durable state commit. Có thể mất event khi client tắt/mạng đứt; lấy lại state qua API khi reconnect.
- Một runtime process Node không đồng nghĩa mọi thao tác chạy song song. Giới hạn native decode, decompression, synchronous DB query và I/O bằng batch/concurrency; tránh giữ event loop quá lâu.

### 3.2. Layout đề xuất (không phải cây source upstream)

Nếu clone gốc đang ở root, giữ source cũ làm reference đến khi hoàn tất. Có thể thêm `server-nest/` và giữ `UI/Web/` tại vị trí upstream để giảm thay đổi. Nếu người dùng muốn repo đích độc lập, tạo repo riêng rồi copy/reuse UI được phép; pin upstream ref trong docs. Không thay đổi upstream history hoặc xóa C# theo suy luận.

```text
<workspace>/
  PROJECT_CONTEXT.md
  KAVITA_TO_NESTJS_MIGRATION_PLAN.md
  # upstream source retained as reference, or separate read-only worktree
  UI/Web/                     # Angular from pinned baseline
  server-nest/
    package.json
    package-lock.json
    tsconfig.json
    nest-cli.json
    src/
      main.ts                 # HTTP composition root
      worker.ts               # worker composition root, if required
      app.module.ts
      config/
      common/                 # genuinely shared primitives, no business dumping ground
      infrastructure/
        database/
        storage/
        queue/
        media/
        realtime/
        http/
      modules/
        auth/
        users/
        libraries/
        catalog/
        scanner/
        metadata/
        reader/
        progress/
        bookmarks/
        collections/
        reading-lists/
        search/
        settings/
        tasks/
        admin/
        integrations/
      migrations/
    test/
      unit/
      integration/
      contract/
      e2e/
      fixtures/
    scripts/
    Dockerfile
  contracts/
    upstream/
    # generated spec/compatibility reports, according to repo conventions
  docs/
    PORT_STATUS.md
  compose.yaml
```

Tên module và split chi tiết có thể thay đổi khi source được đọc. Không bắt buộc mỗi module có đủ controller/service/repository nếu không có nhu cầu. Không tạo hàng trăm file rỗng chỉ để khớp cây.

### 3.3. Quy tắc dependency và boundary

- Controller xử lý transport (validation, request context, serialization, headers/status). Business services thực hiện use case; không chứa parsing HTTP objects trực tiếp.
- Module sở hữu entity/use case liên quan. Truy cập cross-module qua service/interface rõ ràng; hạn chế circular imports và `forwardRef` không có lý do.
- Storage/format/queue/realtime/external integrations sau boundary adapter. Domain không phụ thuộc trực tiếp vào package cụ thể khi khả năng thay đổi đáng kể.
- ORM entity khác public DTO. Không serialize toàn bộ entity ra client; mapping field allowlist chống vô tình lộ secret hoặc đổi contract.
- Internal type strict, validated config và request validation. Upstream enum/null/optional được map ở compatibility layer; không ép conversion mất precision.
- Database transaction nhỏ và rõ ràng; không giữ transaction khi decode ảnh/đọc archive/network. Compute trước khi ghi, áp dụng transaction có rollback.
- Các thao tác mutable có idempotency theo use case; job retries phải an toàn.
- Không xử lý file lớn bằng `readFileSync`/buffer toàn bộ hoặc chạy CLI sync trên request thread. Dùng streaming, async I/O và worker/out-of-process phù hợp.
- Source logs không chứa password, auth key, refresh token, OIDC secrets, URL chứa credentials hoặc nội dung truyện private.

### 3.4. Mapping C# → NestJS

| Upstream concept | Target |
|---|---|
| ASP.NET Core host, DI, middleware | Nest application/module composition, middleware/filter/interceptor |
| Controller/routes | Nest controllers + exact route compatibility |
| DTO, model binder, System.Text.Json | TypeScript DTO + validation + explicit wire serialization/mapping |
| EF Core entity/repository/DataContext | TypeORM entities/repository & transaction manager + explicit migrations |
| C# service/interface | Injectable provider và TypeScript interface/token nếu hữu ích |
| Hosted service / job scheduler | Queue worker, scheduler, job handlers |
| .NET Identity/auth | Nest auth/authorization service và guards; credential compatibility verified separately |
| NetVips | Sharp/libvips |
| Archive/file library | Format adapters; maintained native/tool/library per P00 result |
| SignalR | Protocol-compatible gateway hoặc explicit client transport bridge đã duyệt |
| OpenAPI/Swagger | Static reference spec + generated target spec + contract tests |
| Native build/release | Node production build + multi-stage Docker image, native run instructions |
| .NET tests | Port behavioral assertions + Jest/Supertest/Playwright; oracle differential tests |

---

## 4. Parity inventory và contract baseline

### 4.1. Inventory bắt buộc ở P00

Sinh list machine-readable từ chính `openapi.json` của checkout:
- Duyệt `paths` và HTTP methods, lưu method/path, operationId (nếu có), group, security, request/response schema refs, content types, deprecation flag.
- Trích schemas liên quan, headers, query/path params, allOf/oneOf/enum/nullability, required/default.
- Kiểm tra route/operation chưa xuất hiện trong OpenAPI: controller/routes attributes, middleware endpoints, static SPA, health, assets/download, webhooks, auth callbacks, streaming, SignalR/WS, OPDS/device sync và option-gated behavior.
- Tìm client API call sites của Angular theo nhóm module, không cần đọc mọi component lúc onboarding. Bổ sung những route được UI gọi mà spec chưa mô tả đủ.
- Inventory background tasks/schedules (job ID/trigger/scope/side effect), settings, media types và scanner rules, external integrations, database schema families.
- Inventory capability theo README/wiki, actual UI nav và source registration. Mỗi capability phải có phase/task ID.
- Đối chiếu inventory với `PROJECT_CONTEXT.md`; source/runtime của baseline thắng tài liệu rolling.

Mẫu manifest (tên field chỉ là schema kế hoạch, không phải upstream schema):

```json
{
  "baseline": {
    "commit": "<actual git SHA>",
    "ref": "<tag or branch>",
    "openapiSha256": "<computed>",
    "oracle": "<build or pinned matching image>"
  },
  "items": [
    {
      "id": "api:GET:/api/Reader/image",
      "kind": "api",
      "ownerTask": "P06-T02",
      "state": "PLANNED",
      "contractSource": "contracts/upstream/openapi.json",
      "testEvidence": [],
      "notes": "Verify query/schema/auth from pinned source"
    }
  ]
}
```

Tên operation ví dụ chỉ dùng nếu thực sự tồn tại ở checkout. Không copy manifest ví dụ rồi báo inventory hoàn chỉnh.

### 4.2. Các nhóm feature tối thiểu

Bảng này là checklist phạm vi, không thay thế inventory phát sinh:

| ID nhóm | Capability | Phase triển khai |
|---|---|---|
| F01 | First-run, server configuration, health/version, user-facing settings | P01, P02, P09 |
| F02 | Accounts, authentication, authorization, auth keys, sessions, roles, library permissions, age restrictions, account lifecycle | P03 |
| F03 | Libraries, roots/type/settings/excludes, catalog queries, catalog identity | P02, P05, P07 |
| F04 | Media raw images, archive CB*, ZIP/RAR/7z và các format baseline, cover/thumb, secure file serving | P04, P06 |
| F05 | Scanner incremental/manual/forced, watcher/polling, grouping, rename/delete safety, analysis, indexing | P05, P08 |
| F06 | Metadata ComicInfo, EPUB/PDF metadata, aggregation/locks, tags/contributors/relationships, covers | P04, P05, P07 |
| F07 | Reader for manga/comic/webtoon + ebook/PDF, page/asset streaming, navigation/profiles | P06, P10 |
| F08 | Progress, history, bookmarks, statistics/rating/review nếu local | P06, P07, P09 |
| F09 | Dashboard, list/filter/search/sort, collections, want-to-read, reading lists, import/export nếu baseline có | P07 |
| F10 | Background jobs queue/scheduler/retries/status, scan events, realtime | P01, P08 |
| F11 | Admin/user/media settings, tasks/maintenance, logs, backups, restore, diagnostics, usage collection | P09, P12 |
| F12 | OPDS/third-party readers, device sync, Kobo/KOReader nếu có, OIDC/email/external provider local hooks | P03, P10 |
| F13 | Kavita+ local integration surfaces và entitlement lifecycle nếu open-source/authorized | P10 |
| F14 | Web UI routing/deep links/static assets, locale/theme/preferences, toàn bộ feature UI | P01, P11 |
| F15 | Migration state, restore/cutover, package/install/update | P12, P13 |

Nếu P00 tìm thấy capability khác chưa thuộc bảng, thêm vào manifest và giao phase; không coi F01-F15 là danh sách kết thúc cứng.

### 4.3. Ma trận contract cần verify

| Contract | Những đặc tính cần bảo toàn |
|---|---|
| Routing | Method, exact path, prefix/base URL, path casing nếu client phụ thuộc, query decoding, redirects |
| JSON | Field names/casing, nullable/optional/missing, arrays, dates/UTC, decimal/ranges, string/int IDs, booleans/enums |
| Collections API | Pagination, counts, filters, ordering/tie-break, duplicates, empty/null states |
| Auth | Headers/token/cookies theo version, login/refresh/revoke, permission, expiry, role sandbox, external client auth |
| Status/errors | 2xx/4xx/5xx tương ứng, error body, validation, forbidden vs not-found theo policy |
| Media | Content-Type, length/range/cache/ETag nếu baseline có, page indexing, disposition, responsive streaming |
| Events | Negotiation/connection/auth, event names/payload, targeted recipients, ordering/reconnect |
| Filesystem scanner | Naming/grouping precedence, insert/update/delete/rename, timestamps, transaction/metadata lock, inaccessible roots |
| Public/private | Không lộ restricted content qua search, cover, download, history, OPDS, realtime, media cache |
| Config & upgrade | Defaults, persistence/versioning, path mapping, backup/restore, task lifecycle |
| Third-party | OPDS/device sync XML/JSON, auth, pagination, ranges, IDs, deprecation and provider-specific behavior |

### 4.4. Oracle và differential test strategy

- Chạy upstream đúng commit/tag bằng build native hoặc image matching; không dùng image latest khác SHA để kết luận parity.
- Hai instance dùng **hai bộ config/DB/caches độc lập** và cùng fixture media bất biến. Nếu test delete/move thì copy fixture riêng cho mỗi instance; không để hai scanner chạy trên thư viện production.
- Dùng tài khoản test admin A, user B (được share subset), user C (không share hoặc age-restricted), auth key test. Credentials ngẫu nhiên/local; không lưu vào báo cáo.
- Golden fixtures lấy output từ oracle, cùng input và version. Lưu request, expected shape/status, dữ liệu liên quan, run context và normalization.
- Normalize đúng phần nondeterministic: timestamps, generated tokens, randomized IDs, origin URL và thứ tự chỉ nếu contract không quy định. Map ID theo stable logical identity (library/series/chapter/fixture), không bỏ trường quan trọng để match.
- Mutation tests phải setup cùng precondition, kiểm tra response + observable state sau gọi. So sánh state qua API hoặc DB read-only khi cần.
- Media comparison ưu tiên hash bytes khi upstream trả nguyên file; nếu transcoding khác encoder, đối chiếu dimensions, pixel/visual tolerance, ordering/content type theo định nghĩa được duyệt.
- Nếu oracle có bug/security issue, ghi case và expected difference; không tái tạo lỗ hổng.
- Không bypass differential verification vì endpoint có Swagger. OpenAPI validation chỉ kiểm schema, không chứng minh nghiệp vụ.

---

## 5. Roadmap thực thi, milestones và dependency

```text
P00 Baseline + inventory + critical spikes
  -> P01 Foundation / API harness / jobs primitives
  -> P02 Persistence and catalog domain
  -> P03 Auth / users / access control
  -> P04 Storage / formats / media primitives
  -> P05 Scanner / metadata / library indexing
  -> P06 Manga/comic reader / media / progress
  -> P07 Catalog APIs / search / user collections
  -> P08 Jobs / watcher / realtime completion
  -> P09 Admin / settings / maintenance
  -> P10 Full format features + external protocols/providers
  -> P11 Angular end-to-end integration
  -> P12 Migration / packaging / deployment / NFR
  -> P13 Full parity audit, release and cutover readiness

P14 optional extensions only after core parity gate.
```

Thứ tự chính tuần tự để agent dễ theo dõi. P00 chạy spike cho auth/media/realtime; P01 tạo hạ tầng tối thiểu cho job/event; P08 mới hoàn tất toàn bộ background semantics sau scanner/reader. UI smoke chạy từ P01/P03 và mỗi milestone, P11 không phải lần đầu tích hợp.

| Milestone | Gate | Kết quả có thể demo |
|---|---|---|
| M0 | G0 cuối P00 | Baseline pinned, upstream oracle và inventory; không còn quyết định kiến trúc critical bị bỏ ngỏ |
| M1 | G1 cuối P03 | Nest host + DB + first-run/login, permission, API harness; UI boot cơ bản |
| M2 | G2 cuối P06 | Manga vertical slice: library → scan → metadata → read → progress, secure media |
| M3 | G3 cuối P09 | Core catalog/admin/jobs/event workflows đầy đủ theo scope |
| M4 | G4 cuối P11 | Full supported media + integrations, Angular UI end-to-end |
| M5 | G5 cuối P12 | Migration dry-run, install/update/backup + performance/security tests |
| M6 | G6 cuối P13 | Full manifest verified hoặc approved exception, standalone release candidate |

Các phase sau có acceptance criteria riêng. Mỗi task được triển khai thành thay đổi nhỏ, testable. Không cần tạo một Git branch/PR cho từng dòng checklist nếu không phù hợp workflow repo.

---

## 6. PHASE P00 — Baseline discovery, compatibility spikes và scope freeze

**Mục tiêu:** tạo baseline có thể kiểm chứng và tháo gỡ blocker kỹ thuật trước khi viết backend hàng loạt.

### P00-T01 — Xác nhận checkout và môi trường

- Đọc context + plan. Xác nhận root, `git remote -v` (redact URL credentials), `git status`, branch/tag và `git rev-parse HEAD`.
- Kiểm tra `global.json`, `Kavita.sln`, project manifests, `UI/Web/package.json` và lockfile, Dockerfile, build/release configs, CONTRIBUTING, LICENSE, repo-specific instructions.
- Pin exact upstream SHA; nếu v0.9.2 là image oracle nhưng checkout không cùng version thì build checkout hoặc chọn baseline đúng với user. Không silent checkout/downgrade. Ghi repo commit, SDK/Node/npm/platform, image digest nếu dùng.
- Nếu dirty checkout có thay đổi của user, không reset/clean. Tạo worktree tách hoặc xin quyết định.
- Xác định Windows 11 dev và Linux deployment; container trên Linux, amd64 bắt buộc theo default. Xác định ARM64/ARMv7/native nếu user cần; nếu muốn giữ toàn bộ target upstream, liệt kê và verify packaging riêng.

**Acceptance:** PORT_STATUS có exact SHA, upstream version/ref, toolchain thực tế, trạng thái source reference; không có dữ liệu user bị ghi đè.

### P00-T02 — Dựng upstream oracle

- Chạy hoặc build upstream từ pinned source. Dựng instance test riêng, kiểm tra health, first-run, login, library setup, scan mẫu, đọc raw image/CBZ và lưu progress.
- Lưu log command và kết quả. Chạy test upstream có liên quan nếu build khả thi, phân biệt PASS/FAIL và known failure.
- Tạo fixture synthetic: ảnh tự sinh với màu/số trang khác nhau, CBZ, ComicInfo, EPUB mẫu hợp pháp tự tạo, PDF mẫu và archives test, không dùng truyện của người khác.
- Tạo script seed/setup bằng API hoặc UI phù hợp bản source. Không giả định endpoint tồn tại từ wiki.
- Kiểm tra đường dẫn media/config rõ ràng và tránh port collision.

**Acceptance:** oracle khởi động lại được, snapshot environment ghi nhận; golden smoke có expected responses. Nếu không thể khởi chạy do môi trường hoặc dependency, đánh dấu BLOCKED_ORACLE, không tự tuyên bố full parity từ OpenAPI.

### P00-T03 — Inventory contract, capability và DB

- Copy spec baseline và checksum; sinh parity-manifest theo mục 4.
- Thu route groups, security/auth, public routes, binary/file endpoint families, notification hub/protocol, scheduled job families, optional provider integrations.
- Làm DB schema inventory từ migrations/models và DB test instance (read-only introspection) gồm tables, columns types, defaults, constraints/index, relations và migration version.
- Inventory Angular API service interfaces + route group consumers, xác định UI phụ thuộc event/stream/download nào.
- Xác định feature demo matrix ở cuối plan và gán ownerTask. Chỉ đọc file/source liên quan entry points; chi tiết sẽ được đọc tiếp từng phase.

**Acceptance:** mọi discovered operation/capability có owner phase/task (không UNMAPPED), lưu danh sách unresolved details. Không dùng số lượng API theo bài viết bên ngoài thay count thực.

### P00-T04 — Spike stack và packaging

Làm spike nhỏ, có thể throwaway, không phải architecture production:

1. Node LTS + Nest stable + Express; thử build TypeScript, DTO/Swagger, binary/stream response, test runner.
2. TypeORM và SQLite driver: verify native binary Windows/Linux, migration, foreign keys, WAL, concurrent reader/worker, write locks, backup mechanism. Nếu better-sqlite3 query chặn event loop ở stress sample, ghi phương án khác (worker/database driver hoặc backend thay thế), không đổi DB tùy tiện.
3. Sharp: decode large/synthetic image, JPEG/PNG/WebP/alpha, EXIF orientation, limits, native binding và multiarch.
4. Archive: CBZ/ZIP random page, CBR/RAR version(s), CB7/7z, CBT/tar format baseline, encrypted/invalid archives; chọn library/external tool có hỗ trợ phù hợp. Kiểm tra ARM/native packaging nếu trong scope. Không assume yauzl đọc được RAR/7z.
5. PDF / EPUB: xác minh reader asset contract cần render PDF/image hay forward bytes/range, OPF/spine/TOC/assets/resolution; thử engine đủ cho baseline. Chọn công cụ native/library dựa trên capability, license và output tests.
6. BullMQ/Redis: job persistence, retries, cancellation/queued state, worker restart, scheduler, single active scan; verify service topology. Nếu user cần single-process no Redis, đánh giá durable queue có backend phù hợp và ghi tradeoff thay vì giữ job queue mất trạng thái.
7. OAuth/OIDC/font/theme/third-party as applicable: xác định credential/test provider local, không gọi production services vô cớ.

**Acceptance:** từng spike có code/test minimal, package candidates, license/runtime constraints, quyết định chosen/ rejected có lý do. Chốt exact versions/lockfiles trước P01.

### P00-T05 — Spike SignalR / realtime compatibility (blocking critical decision)

- Xác minh upstream có SignalR/real-time hay không và Angular client đang kết nối protocol/transport nào. Tìm hub registration, auth, negotiate paths, client method names, sends/groups, reconnect behavior. Chỉ mở phần source này.
- `@microsoft/signalr` là **JavaScript client**, không phải Nest server; Socket.IO/WebSocket không tự nói được SignalR wire protocol.
- Nếu cần Angular upstream và third-party clients không đổi: lựa chọn A là gateway Node tương thích phần ASP.NET Core SignalR protocol baseline thực sự dùng (negotiate, handshake, transports, framing, JSON/MessagePack nếu dùng, authentication, invocation/callback, ping/close, reconnect, group targeting). Đánh giá maintained library trước; nếu tự implement phần subset thì giới hạn rõ theo spec và test client thật.
- Lựa chọn B: port notification abstraction, thay Angular client adapter sang WebSocket/SSE/native Nest gateway, giữ event payload và behavior. Cách này giảm rủi ro kỹ thuật nhưng **không phải SignalR wire compatibility**, phải có quyết định người dùng nếu client cũ cần tương thích.
- Không giữ .NET SignalR sidecar như production dependency âm thầm. Nếu cần bridge tạm để development, ghi temporary và gate bắt buộc xóa trước release.
- Dùng client thực và simulated users để prove connect, receive event scoped theo user/library, disconnect/reconnect, forbidden connection/subscription; không chỉ test server socket đơn giản.

**Acceptance:** chọn A hoặc B dựa trên test. Mặc định ưu tiên A nếu strict compatibility khả thi. Nếu A không khả thi và B ảnh hưởng client, ghi blocker và hỏi chủ dự án; không bắt đầu P08 với assumption sai.

### P00-T06 — Scope và license review

- Xác nhận tất cả capability trong baseline là scope trừ ngoại lệ được duyệt.
- Ghi các external premium/remote service, credentials, các vùng không thể test và alternate test local. Không crack/bypass.
- Giữ license/source notices; lập danh mục dependency license kể cả bundled archive/PDF tools. Định hướng phân phối target cần phù hợp GPL. Nếu cần tên/product branding riêng, ghi thay đổi riêng; không tự xóa attribution.
- Xác định migration legacy data có yêu cầu giữ IDs, account password/auth keys, progress, user settings không. Nếu chưa có data thật, thiết kế importer/test synthetic để không block full port. Không tự truy cập dữ liệu cá nhân.
- Ghi deployment defaults, expected workload, benchmark baseline. Nếu chưa có mục tiêu scale, dùng workload đề xuất trong P12 (không hứa SLA).

**Gate G0:**
- SHA pinned + oracle chạy và smoke evidence; inventory mapped.
- Spike media/DB/queue/realtime có phương án khả thi; các blocker thực sự đã giải quyết/được chủ dự án chấp thuận.
- License/scope/baseline decisions và contract strategy được ghi nhận.
- Không có source reference bị sửa hoặc data thật bị tác động.

---

## 7. PHASE P01 — NestJS foundation, configuration, API infrastructure

**Prerequisites:** G0 pass.

### P01-T01 — Bootstrap target

- Tạo NestJS app trong target folder/repo theo D01-D05. Pin Node/npm/package versions, lockfile, compiler strict, lint/format rules tối giản. Không upgrade Angular nguyên bản chỉ vì backend mới.
- Tổ chức modules và adapters theo mục 3; skeleton chỉ gồm modules cần cho phase gần nhất, không sinh rỗng toàn bộ module giả.
- Root scripts dự kiến: `dev`, `build`, `start`, `start:worker` (nếu tách worker), `test`, `test:integration`, `test:contract`, `test:e2e`, `lint`, `typecheck`, `migration:run`, `migration:show`. Đặt tên theo conventions đã có; test scripts phải chạy thật.
- Tạo config loader typed, validate startup config, safe defaults dev/prod. Phân biệt environment variables, server settings persist trong DB/config và overrides.
- App startup fail-fast nếu path/config bắt buộc không hợp lệ, graceful stop (HTTP, workers, DB, cache), structured logs và request correlation.

**Acceptance:** clean install bằng lockfile + build + unit smoke; không có secrets trong Git; start/stop lặp lại thành công.

### P01-T02 — HTTP compatibility infrastructure

- Map global API prefix, version route strategy và base path của baseline. Kiểm tra URL generation ở reverse proxy, encode/unicode path.
- Implement global error mapping/validation/serialization theo upstream conventions, không trả shape Nest mặc định nếu client mong DTO khác.
- Bảo toàn model-binding semantics route/query/body (case, arrays, booleans, missing/null, decimal) dựa theo operation. DTO validation tránh tự coercion sai.
- CORS/config proxy/trust headers, size limits, upload parser (chỉ các route cần), request timeout và streaming cancellation.
- Health/version/setup routes theo baseline; health thực sự phản ánh khả năng phục vụ, không report healthy khi DB initialization fail.
- Serve Angular static asset và SPA fallback: `/api`, auth callback, realtime/OPDS routes và media requests phải không rơi vào HTML index. Dev proxy để dùng UI upstream trỏ target.
- Swagger/OpenAPI export target spec; không publish debug Swagger production mặc định nếu upstream/policy không yêu cầu.

**Acceptance:** HTTP tests cho health/404/bad request, binary fake fixture path test, URL base path và SPA deep link; spec generate được.

### P01-T03 — Test harness

- Jest + Nest testing/Supertest cho unit/integration/e2e API; Playwright theo UI flows sau.
- Test database/temp dirs isolated mỗi run. Không dùng fixture mutation chung hoặc live library; chạy repeat ở môi trường sạch.
- Tạo differential runner HTTP với configurable oracle URL/target URL, setup/teardown, ID mapping và normalization.
- Thêm test tự kiểm đếm operation route mapping từ manifest; fail khi route "implemented" chưa có tests hoặc missing method/path.
- CI baseline: clean install, typecheck, lint, build, unit tests. Integration/contract test cần oracle có job riêng; nếu môi trường không đủ thì report NOT RUN (không lấp bằng unit tests).

**Acceptance:** chạy sample differential testcase health/setup, fail có chủ đích khi mismatch, test fixtures và reports reproducible.

### P01-T04 — Job / event primitives

- Define job input/identity/scope/result state và event publishing interface dựa trên baseline. Không port scanner khi DB chưa có.
- Queue integration + scheduler bootstrap; handler stub chỉ cho test task riêng, không expose upstream endpoints giả.
- Worker graceful shutdown, retry policy, error state, bounded concurrency per class, independent config/db connections. Durable queue persistence, no eviction, log worker errors, shutdown signals.
- Định nghĩa notification boundary có thể dùng adapter đã quyết định ở P00; test broadcast scoped của fixture event.

**Acceptance:** job fixture successful + failure + retry + restart; state được lưu; event fixture test không leak tới user không đủ quyền. Chưa gọi đây là scanner parity.

**Exit P01:** Foundation chạy độc lập, contract harness sẵn, CI build/test pass, không có feature placeholder trong production API.

---

## 8. PHASE P02 — Database, domain model và repository

**Prerequisites:** P01 pass.

### P02-T01 — Schema mapping và migration strategy

- Đọc upstream DataContext/entities/migrations liên quan Library/Series/Volume/Chapter/File, metadata, user state. Dựa vào schema inventory; chỉ cần đọc domain mapping theo từng nhóm trong phase.
- Lập mapping upstream field/relationship → target entity/type/constraint/index/DTO. Xác định nullable, cascade, soft delete (nếu có), unique/composite key, enum mapping, datetime/timezone, ordering, concurrency/version.
- Quyết định ID policy cho target: mặc định giữ giá trị numeric/string ID và semantics API; có thể khác physical schema, nhưng legacy import phải map stable identity. Không encode ID thành UUID nếu UI/OPDS yêu cầu int.
- Không dùng trực tiếp EF Core schema với TypeORM `synchronize: true`. DB target nằm path riêng. Tạo migrations explicit và kiểm reproducible init/upgrade.
- Bật FK enforcement và chọn WAL/busy timeout khi được spike chứng minh. Database file nằm local persistent disk, không mount SQLite trên network filesystem không phù hợp (media có thể ở network).
- Seed default settings và data thật sự cần cho first-run. Không seed password mặc định production hoặc bỏ qua bootstrap auth.

**Acceptance:** chạy migrate trên DB rỗng, migrate repeated không phá state, FK/unique tests, query explain cho catalog indexes chính, schema mapping có nguồn.

### P02-T02 — Catalog entities và state

Các entity families cần hiện diện nếu baseline có:
- Library + folder/root, type/settings, access mapping.
- Series/Volume/Chapter/MediaFile/page-related metadata; stable identity và hierarchy.
- Series/chapter metadata, person/contributor roles, genre/tag/publisher/relationship.
- Config/server settings, scan state/file snapshot, cover/media asset references.
- User/account/session/credential/permission; progress/bookmarks/history/preferences.
- Collections, reading lists/items, user state/rating/review/stats nếu baseline có.
- Jobs/task status và external provider state (không lưu secrets plaintext tùy tiện).

Không tạo tất cả entity cuối cùng theo suy đoán. Bắt đầu catalog core; các phase sau thêm schema qua migrations khi kiểm chứng source. Model từng feature đầy đủ khi phase đó được nghiệm thu.

### P02-T03 — Repository và transaction boundaries

- Repository methods theo use case thay vì expose query tùy ý từ controller.
- Catalog lookup/query có pagination/filters, stable sorting, include relation khi cần; parameterized queries.
- Chuẩn hóa path identity và library scope. Không giả định series name duy nhất toàn DB; xác định quy tắc tách thư viện và localized name.
- Tests transaction rollback, duplicate prevention, related state consistency, delete/reparent semantics.
- Tránh n+1 queries. Batch queries, projection DTO, index theo query baseline; không eagerly load mọi pages/metadata.

**Acceptance:** domain/repository fixture tests, mappers roundtrip, negative invariants; database migration/test clean.

### P02-T04 — Minimal library configuration API

- Port CRUD/read/setup của library roots/settings cần để scanner và UI hoạt động, từ manifest. Path validation, library types, exclude rules, allowed formats.
- Nếu auth P03 chưa hoàn tất, chỉ chạy integration tests bằng controlled test context; không publish admin endpoint không auth trong runtime deploy.
- Tạo API DTO/mapping contract-safe và test against oracle.

**Exit P02:** catalog DB có thực thể và transaction/query core; library config tạo được trong test environment; production auth gate chưa vượt nếu P03 chưa pass.

## 9. PHASE P03 — Identity, authentication, authorization và first-run

**Prerequisites:** P02 pass. Đọc account/auth endpoints, DTO, user model, identity config, middleware/guards và upstream security tests theo nhóm P03.

### P03-T01 — First-run, user lifecycle và credentials

- Reproduce first-run/setup behavior và initial admin creation từ source. Đảm bảo không tạo admin thứ hai qua race condition hoặc endpoint setup sau khi initialized.
- Port account registration/invite (nếu baseline hỗ trợ), login, password management/reset, edit profile, disable/delete user và admin roles.
- Password hashing dùng thư viện maintained, algorithm có security properties phù hợp; không lưu plaintext. Nếu giữ user từ ASP.NET Identity, kiểm tra exact stored hash formats/version và implement verifier đã review, hoặc migration reset credential có sự đồng ý. Không giả định hash C# có thể trực tiếp dùng bcrypt/Argon2.
- Refresh/session expiration, logout/revoke/rotate tương thích contract. Không hardcode JWT secret; validate audience/issuer/signature/exp theo design đã chốt. Không import token đang sống mặc định.
- Email flow nếu liên quan invite/reset: port content/behavior an toàn, test SMTP local/mocked; không gửi email thật trong CI.

**Acceptance:** first-run race/duplicate, login valid/invalid, expiration/refresh/logout, disabled user, admin change/reset tests; UI login thật với backend mới.

### P03-T02 — Auth Keys và compatibility auth

- Inventory auth schemes theo route (JWT, header Auth Key, cookie, auth query only when baseline clients require). Đọc operation và auth handler, không tự thống nhất route mà làm mất client compatibility.
- Implement generate/rotate/expire/revoke auth key, scoped user identity, key storage bảo mật. Never return others' key; redact secrets from diagnostics.
- Integration test header `x-api-key`, plugin authentication exchange nếu baseline có, key expiration và permission equivalence.
- Query key nếu bắt buộc để phục vụ reader client cũ: xử lý hợp lệ theo contract, redaction, không dùng URL chứa key trong logs/share link. Nếu loại bỏ query auth vì security, cần explicit difference/approval.
- Revoke/invalidate khi user disabled hoặc role revoked theo behavior baseline.

**Acceptance:** AuthKeys hoạt động với API sample/reader client, expired/revoked/unknown key fail; không có secret trong log.

### P03-T03 — Centralized authorization

- Mapping permissions/admin role/library share/age restrictions, download privilege, readonly/profile/change restriction và role khác thực tế.
- Guard/policy service hỗ trợ resource IDs; resolve library/series/chapter/page relation từ DB, không tin libraryId riêng client gửi. Check parent ownership/library access cho ID nested.
- Apply authorization tại mọi catalog/media/search/progress/download/opds và admin routes theo contract. Access decision trước cache hit/send file; không chỉ dựa vào UI hiding.
- Test user A admin, B chỉ library X, C restricted; request ID direct đối với library Y, cover, page, search, collections, bookmark, progress. Không leak tên, thumbnails, count, paths, stats hoặc event.
- Phân biệt read/download permission. User progress và bookmark dùng authenticated principal, không cho ghi thay người khác qua body.
- Test auth/authorization matrix generated từ parity manifest; routes không annotated explicit policy phải fail audit.

**Acceptance:** deny-by-default cho protected endpoints, auth matrix đủ positive/negative; no cross-library/user leakage; security exceptions có lý do.

### P03-T04 — User/admin management và OIDC interfaces

- Port user administration routes, library shares, restrictions, preferences, role changes, account locks/visibility.
- Tạo OIDC integration boundary và settings + callback contract; hoàn thiện provider e2e ở P10 nếu phụ thuộc provider local. Không làm fake OIDC success.
- Session contract và base path phải tương thích frontend. Handle logout across clients, disabled/role-revoked user và cache invalidation.
- Smoke Angular login, create/invite user, assignment of libraries, two simultaneous browser profiles.

**Gate G1 (M1):** DB/app bootstrap/health/login/user/access control pass; protected library endpoints thật; auth e2e trên UI; không có open admin route hoặc placeholder success. OIDC chưa được certify nếu P10 chưa hoàn thành; ghi riêng planned sub-capability.

---

## 10. PHASE P04 — Storage, format adapters, archive và image pipeline

**Prerequisites:** G1 pass. Module này là hạ tầng dùng chung scanner/reader.

### P04-T01 — Storage boundary & path safety

- Define local filesystem storage service: configured root, list, stat, open/read stream, canonical path resolution, existence/accessibility, safe temp paths và media asset path construction.
- Normalize Windows/Linux separators, trailing slash, UNC/network mount cases, Unicode NFC/portable behavior, case sensitivity theo filesystem thực tế. Không lower-case paths vô điều kiện.
- Chỉ resolve media paths liên kết entity/library hoặc admin path browser trong phạm vi được phép. Validate canonical path/root containment và symlinks/reparse points; không dùng string prefix đơn giản.
- Không phát absolute paths cho user thường nếu baseline không cho phép; không mapping public static route trực tiếp tới toàn media root.
- Copy/move/delete nếu upstream có feature: gate admin quyền ghi, explicit physical deletion semantics; default reader operations read-only. Không tự xóa nguồn file khi xóa catalog.
- Temp/media cache/config tách thư mục, quyền hạn least privilege, atomic write/rename trong cùng filesystem khi khả thi.

**Acceptance:** unit/integration Windows + Linux path fixtures, traversal/symlink/absolute path mismatch, inaccessible root, read-only media và file stream hủy request.

### P04-T02 — Media format registry / FileInfo

- Từ upstream formats và library settings, tạo registry danh mục extension, magic/type detection phù hợp, allowed format theo library type, supported features (enumerate pages, read metadata, get cover, stream original, render).
- Define adapter interface minh họa: `probe`, `readMetadata`, `listPages`, `openPage`, `openOriginal`, `extractCover`, cleanup. Chỉ định method thực sự cần; không làm registry generic quá mức.
- Stable page descriptor không chứa host path trực tiếp trên API; giữ thứ tự tự nhiên và behavior duplicate/archive entry theo baseline.
- Media file change invalidates cache/analysis metadata; scope per content/file version.

**Acceptance:** adapters chọn đúng cho mỗi định dạng; unsupported/invalid được xử lý có status/diagnostic; không phân loại nhầm format vì extension đơn lẻ.

### P04-T03 — Raw image và CBZ/ZIP

- Raw image adapter enumerate ảnh được hỗ trợ, natural sort theo rules; không đưa sidecar/cover không đúng semantics vào page list. Scanner grouping thuộc P05.
- CBZ/ZIP adapter enumerate central directory/entries và đọc random page/metadata/covers từ archive, không giải nén toàn bộ khi không cần.
- Decode name/encoding/nested directories, ignore non-page files theo baseline, validate entry count, declared/uncompressed size, actual extracted bytes, compression ratio, nesting/time/resource limits. ZIP entries chứa path invalid/absolute/traversal/symlink phải reject hoặc handle an toàn.
- Không ghi file ra ngoài temp root; tránh archive bomb và resource amplification. Close streams, cleanup temp kể cả error/cancel.
- Fixture: 1/2/10 trang, tên `1.jpg`, `2.jpg`, `10.jpg`, zero-padded, Unicode, ComicInfo root, invalid/unsupported/password-protected file, missing/corrupt entries, security test fixture giới hạn kích thước an toàn.

**Acceptance:** page count/order và metadata fixture match oracle; decode/extract error không crash host; secure bounds pass.

### P04-T04 — CBR/RAR, CB7/7z, CBT/tar và các archive baseline

- Implement mỗi archive family mà inventory phát hiện bằng thư viện/tool P00 đã chọn. Hỗ trợ version variants mà upstream thực sự hỗ trợ; không hứa mọi RAR/7z codec.
- Nếu dùng external process (7-Zip/libarchive hoặc tool khác): không shell interpolation; allowlist binary, argv tách, input path từ trusted resolver, timeout/cancel, no unsafe extraction, sandbox/resource limits nếu có. Bundle/install tool đúng license và platform.
- Xác minh random page access và cache strategy. Nếu phải extract, sử dụng bounded isolated temp, namespace theo file version, lock per cache key để tránh concurrent duplicate extraction.
- Fixture theo format baseline; nếu platform thiếu binary hỗ trợ, fail explicit capability check, không silently mark supported.

**Acceptance:** tất cả archive adapters có tests với fixtures hợp lệ và invalid/oversized; P00 portability constraint vẫn đúng; scanner/reader dùng interface chung.

### P04-T05 — Sharp/image processing/cover cache

- Port behavior tạo cover và thumbnails theo source formats, dimensions, normalization/orientation, fit/crop, configured output format, quality, transparency/color profile, WebP/JPEG/PNG support.
- Không re-encode page khi contract yêu cầu bytes nguyên gốc. Tách derived transform khỏi original stream.
- Apply image decoder limits (pixel dimensions/total pixels, input/output sizes, native concurrency), không mở ảnh không tin cậy không giới hạn. Cân bằng threadpool Sharp/worker/runtime.
- Cache keys gồm file version và transform settings; finite disk/TTL/eviction/cleanup phù hợp baseline. Atomic replace; lock chống cache stampede; stale cache khi input đổi phải được invalidate.
- Test golden dimensions/hash hoặc agreed pixel tolerance; ảnh dài webtoon, EXIF orientation, alpha PNG, corrupt image, cover lock behavior (metadata logic P05).
- Không return unrelated user-private cached image khi request thiếu quyền.

**Acceptance:** image fixtures match documented behavior; load sample không làm host block lâu; cache cannot escape configured root; cleanup/rebuild success.

### P04-T06 — EPUB/PDF low-level adapters

- Đọc media extraction, parser và reader asset usages upstream; implement probe/metadata/count/cover và byte/asset access cần cho scan. P10 sẽ hoàn tất specialized reader/UI và sync, không bỏ các formats này.
- EPUB: parse container/OPF/spine/toc/resources, URI resolution và compressed container; XML external entity disabled, unsafe active content isolated/sanitized theo compatibility and security.
- PDF: xác minh required original-stream/range, page count, extraction/render thumbnail/cover; bounded parser/render jobs, malformed/encrypted handling, no execution of embedded scripts/actions.
- Preserve error classification và content type theo baseline. Verify sample fixtures tự tạo.

**Exit P04:** format registry coverage theo baseline được ghi phân loại; tất cả primitive formats có probe/metadata/page/asset functionality cần cho scanner; security/fixture tests pass. Advanced reader/sync vẫn planned P10.

---

## 11. PHASE P05 — Scanner, metadata, library management

**Prerequisites:** P04 pass; sử dụng queue primitives của P01 và DB của P02. Đây là phase phức tạp nhất về nghiệp vụ.

### P05-T01 — Scanner behavioral extraction

- Từ baseline khám phá parser rules theo loại Library: Manga, Comic, Comic Flexible, Image, Book, Light Novel và loại khác thực tế. Tìm parser tests upstream trước implementation.
- Trích các test cases upstream có thể port: sanitize series name, chapter number decimal/range/special, volume, release year, season, localized series, specials, filenames/directory fallback/exclusions.
- Xác định source priority theo library type và settings. Với raw images, grouping folder khác archive; tránh gộp hình/ComicInfo sidecar như feature mới.
- Record fixtures expected identity (series, volume, chapter, page count, media format, metadata) bằng oracle. Không viết regex tự đoán để "match hầu hết manga".

**Acceptance:** parser rule table có test IDs và source pointer; baseline golden fixtures có cả edge cases, no ambiguous behavior silently assigned.

### P05-T02 — Enumeration + incremental detection

- Resolve configured library roots, permitted media types, excludes/ignore rules, one-series-per-folder expectations, network mount state.
- Scan disk candidate snapshot: per-file path/name/size/mtime etc theo source. Verify grain timestamp, forced scan behavior, file newly updated vs unchanged.
- Incremental scan tránh parse/cover decode khi không thay đổi; instrument counters. Không scan toàn filesystem khi scope là series.
- Handle file being copied/partial update, rename/move, unreadable/corrupt file, directory disappearance, root inaccessible. Phân biệt "deleted" và "unable to inspect".
- Compare snapshot to existing catalog; giữ authoritative observation of folder state. Không xóa hàng loạt nếu root mất mount/scan failed hoặc empty unexpected library theo documented safeguard.

**Acceptance:** test add/unchanged/modified/timestamp-preserved/force-scan/delete/moved/missing-root; no loss of catalog on simulated inaccessible root, no duplicate from repeated scan.

### P05-T03 — Parse, grouping và identity reconciliation

- Use media adapter probe + metadata/parser để group series/volume/chapter/page. Numeric sort, decimal/ranges/special keys phải theo behavior upstream.
- Validate group uniqueness per library; localized name merging/reconciliation, duplicate file/display-name cases, multiple roots và mixed media interaction.
- Define stable identity mapping để giữ user history/progress khi source đổi tên ở các trường hợp upstream bảo toàn. Re-group split/merge ambiguous: follow expected baseline and report unavoidable orphan cases rather than inventing mapping.
- Transaction commit per bounded unit (series/consistent batch), rollback khi parse/DB fail. Preserve existing records for failed subfolder as applicable.
- Update/add/remove catalog associations, related metadata and derived assets. Physical media deletion chỉ xảy ra trong explicit authorized operation, không phải default scan.

**Acceptance:** compare upstream/target nested catalog trên fixtures; get counts/chapters/page order/metadata equal under normalization. Progress rename test validate after P06.

### P05-T04 — Metadata engine

- Parse ComicInfo.xml root archive; supported field mapping, typed values, localization, dates, Count/status, genre/tag/contributor splits, relationships, cover flags và metadata-enabled settings theo source/schema.
- EPUB OPF/PDF metadata mapping; fallback vào filename/structure khi field thiếu/corrupt.
- Merge metadata series/chapter theo rules upstream, xử lý conflicting chapter XML, duplicates, case/spacing, custom manual values, field locks. Không áp dụng "last file wins" tùy ý.
- Port admin/user edit API và lock semantics; validate role. Không re-read archive liên tục vì user đổi UI metadata.
- Cover generation selection: file cover vs embedded/page cover vs uploaded cover; Image type cover filename nuance đã nêu trong context.
- XML parser hạn chế size/depth, không resolve external entities/remote resources; defensive parse malformed metadata. Không thực hiện arbitrary HTTP requests từ embedded metadata.

**Acceptance:** metadata fixtures có expected results cho override/fallbacks, lock/refresh, localized name, contributors/tags, invalid XML; compare API responses oracle.

### P05-T05 — Library/series scan API và job integration

- Port library CRUD/settings đầy đủ trong manifest, root selection/status, manual scan/all/series/forced and scoped behavior.
- Enqueue scan job thông qua queue, implement stable job ID/scope và status/result/error. Không trả successful completion khi chỉ mới enqueue; match upstream response semantics.
- Single authoritative scanner concurrency theo baseline, coalesce overlapping library/series requests, protect DB writes. Chặn scan trùng khi scheduler/watch cùng trigger.
- Emit inventory and processing state events đủ để UI có thể refresh; P08 hoàn thiện protocol and restart persistence.
- Port analyze media/refresh metadata/refresh cover jobs khi cần scanner parity, reuse shared services.

**Acceptance:** test API triggers job, queued/running/completed/failed state có evidence, repeated scans idempotent; scoped scan does not touch unrelated library.

### P05-T06 — Filesystem safety regression suite

- Build test fixtures for missing mounted root, permission-denied subfolder, locked/unavailable files, empty read failure, file modified while scanning, rename preserves identity where baseline, split/merge cases.
- Simulate failure with controlled filesystem adapter or test mount, not real user storage. Cross-platform mtime and case tests.
- Check no destructive DB change on error. Verify state consistency after restart/retry; scan result logging no secrets/absolute paths for unauthorized users.

**Exit P05:** complete scanner basic/full format grouping and metadata contract tests green; library catalog matches oracle; scan telemetry/counters demonstrate incremental behavior. Watch/poll scheduling advanced remains P08, not prematurely marked verified.

---

## 12. PHASE P06 — Manga/Comic/Webtoon reader, progress, bookmarks và download

**Prerequisites:** P05 pass. Mục tiêu: end-to-end vertical slice.

### P06-T01 — Reader data / chapter navigation contract

- Inventory reader endpoints/DTO: chapter info/pages, volume/series context, reading mode/profile, next/previous chapter, chapter order, page count, special entries.
- Resolve chapter from authorized content. Ensure next/prev navigation không đi vào restricted library/content.
- Map page index exactly: zero/one base, bounds, one-page chapters, missing page, next chapter at end; test actual client calls.
- Model reader metadata and navigation behavior independent from Angular components.

**Acceptance:** golden chapter/reader response tests including empty/first/last/special/decimal cases; UI can open correct chapter details.

### P06-T02 — Page/media endpoint

- Port `Reader/image` và các media endpoints đúng operation spec. Check permission before file/cache; resolve page descriptor via media registry.
- Stream original bytes or derived output per baseline. Implement content-type, cache-control, conditional/range response only where supported by contract. No JSON base64 hack; no arbitrary path route.
- Handle missing/malformed files, page out of range, invalid id, canceled request and client disconnect. Close file streams/processes promptly.
- Content cache invalidation when archive modified; protect concurrent extraction/stampede. Return correct image even many requests from one chapter.
- Test binary media: count/order/hash/dimensions etc; compare oracle, including non-admin denied and user identity separation.

**Acceptance:** mobile/desktop reader loads pages exactly; no leakage through direct URL/cache; error statuses/headers appropriate; no whole-library scan in page path.

### P06-T03 — Progress state and reading profiles

- Read upstream progress entity/DTO and logic: page number, completion, timestamp, volume/series aggregation, reread/resume, mark-read/unread and optional book position.
- Implement per-user progress writes with authenticated principal and transaction. Validate ID relation/page bounds; preserve expected behavior for read counts and single-page.
- Idempotent updates and concurrency for multiple devices; decide last-write/timestamp semantics from source; no user can alter another user's state.
- Port reading preferences/profiles relevant to manga/webtoon; default and overrides map to UI contract.
- Test two users and two sessions, resume after restart, complete/reset, rename/re-scan retains state where expected, split/merge documented edge.

**Acceptance:** differential response + persisted state across restart; UI continue reading matches oracle; cross-user progress isolation.

### P06-T04 — Bookmark/history and content download

- Port bookmark creation/query/delete and related generated page asset lifecycle. Validate access on create/retrieve; no orphaned assets after deletion/user cleanup.
- Implement read history/use activity required by reader and dashboard; later aggregate stats in P09.
- Port download endpoint for file/chapter/series as baseline, honor download role and content access; stream archive/combined files if upstream does, correct content disposition/UTF-8 names/size/range as needed. Limit archive creation and cleanup.
- Test role allowed vs denied; bookmarked asset private; file missing, Unicode filename, interrupted download and cleanup.

**Acceptance:** bookmark/download workflows through real API and UI pass; restricted resources denied; disk usage bounded on tests.

### P06-T05 — Manga vertical slice demo

Using synthetic library and retained Angular:
1. First-run/login admin.
2. Create Manga and Image libraries; folder scan from fixture.
3. Browse series/chapter, metadata/cover, open CBZ and raw image chapters.
4. Exercise next/previous, RTL/double page and Webtoon scroll where client supports.
5. Mark progress and reopen on second session; bookmark.
6. Login limited user; visible library subset, attempts direct URL/media denied.
7. Restart target host/worker; persist settings, catalog, progress.

**Gate G2 (M2):** manga vertical slice end-to-end verified; scanner/metadata/archive reader and auth negative tests pass; UI has no unimplemented core requests in that workflow. This is intermediate milestone, **not full migration completed**.

---

## 13. PHASE P07 — Catalog API, discovery, metadata editing và user organization

**Prerequisites:** G2 pass, domain and scanner stable.

### P07-T01 — Catalog REST operation groups

- Port all remaining library/series/volume/chapter query and action endpoints in discovered manifest. Include recently added/continue reading/series details/recommended local lists etc if actual source exposes.
- Implement filter/sort/pagination/count aggregation from upstream semantics, distinguish filter scope user/access/library and avoid N+1.
- Match DTOs, empty results, optional fields, sorting stability, multi-select tags/genres, duplicate names, date intervals, locale-aware search if baseline includes.
- Tests representative inputs and edge result sets, no leakage via counts or filter facets.

### P07-T02 — Search and dashboard

- Reproduce search index/query strategies only as needed for behavior; SQLite indexed queries/FTS if suitable after verifying actual search semantics. No Elasticsearch/Meilisearch by default.
- Port filters, smart filters, dashboards/shelves, continue reading, recently added and other home sections used by Angular.
- Check search on title/localized name, creator/tag/genre/metadata, exact/partial matching, sorting/normalization and restricted content visibility.
- Persist user dashboard configuration and preferences per baseline.

**Acceptance P07-T01/T02:** all catalog/discovery operation tests compare oracle, pagination/count/filters and permissions correct under different users.

### P07-T03 — Collections, reading lists, want-to-read

- Model owner/shared/promoted visibility, membership/order, cover, read status and management permissions.
- Port create/edit/delete/share/list operations, add/remove/reorder, duplicate behavior, imported/read-list formats (e.g. CBL if baseline includes), syncing schedules if applicable in P08.
- Ensure list members referring to inaccessible items don't disclose information; user-specific state separate from public/promoted list.
- Test multiple users, mixed library membership, item ordering, missing/removed series or chapters, import malformed list.

### P07-T04 — Metadata edit, cover, relationships and content actions

- Complete all series/chapter metadata editing, tags/people/genre, locks, relationship/alias/localization and age ratings in manifest, manual cover upload/reset; reuse P04/P05 engine.
- Verify update field-level semantics, patch/full replace, enum/null clear behavior and locked fields; preserve manually set data through subsequent scan.
- Port content-management actions if upstream has them; explicitly discriminate index removal vs physical delete, admin grant and confirmation behavior.
- Test data writes, cache invalidation, UI reflects changed result; no mutation allowed to unauthorized principals.

### P07-T05 — UI integration and regression

- Verify dashboard, series details, search/filter, collections/reading lists/want-to-read flows and admin metadata editing.
- Test UI error feedback when API rejects invalid input; no silent empty panel due schema drift.
- Mark each manifest operation only VERIFIED with matching test evidence.

**Exit P07:** catalog, search, organization and metadata edit features reach full local parity; backend runtime has no placeholder endpoints for them.

---

## 14. PHASE P08 — Background systems, filesystem watching và realtime full parity

**Prerequisites:** P07 pass; primitives already present from P01 and scan handlers from P05.

### P08-T01 — Job and schedule inventory completion

- Map every upstream registered job/category: library/series scans, analyze, cover generation, metadata tasks, backup, cleanup, stats, list sync, reading-progress sync, email/external, other actual jobs.
- Replicate scheduling semantics (cron/timezone/enabled/defaults, manual trigger, status, retries, cancellation if exposed). Do not run all jobs at server start unless upstream behavior requires.
- Durable queue job payload small, no raw files or secrets, idempotency by stable target/scope. Application state updated transactionally; ensure enqueue/DB failure reconciliation (avoid job lost after persisted request or duplicate retries).
- Handle worker restart, stalled/failed job, manual retry, retention, graceful shutdown, memory/IO concurrency limits, failure reporting. Don't allow retry storms.
- Protect single logical scanner concurrency, coalesce overlapping scope. Worker can be process separate but same modular codebase.
- Ensure periodic jobs have single scheduler authority even if multiple app/worker processes; use chosen queue job scheduling/lock, don't run duplicate every process.

**Acceptance:** integration tests job lifecycle and restart/recovery, repeated trigger/coalescing, no duplicate catalog changes; verify actual job registry all mapped.

### P08-T02 — Folder watching + polling

- Reproduce library and global modes Automatic/File Watcher/Polling/Off and fallback if relevant to baseline.
- Watcher event handling, debounce/max-wait, skip temporary/non-supported files, incomplete write handling, root availability and network mount fallback.
- Poll state based on documented semantics, forced scan still available, no scan loops on own derived cache changes.
- Ensure watcher registrations are updated when roots/library settings change/delete; detach on shutdown.
- Use fake/mock clock to test debounce deterministically and real filesystem integration tests Windows/Linux. Docker Desktop/network mount behavior from baseline verified when environment allows.
- Guard scan queue from duplicate scope and availability race. Report failures and degraded watcher mode in UI/admin.

**Acceptance:** creation/modification/deletion detected per configured mode, no scanning burst, fallback/error tests, Off mode behavior correct, root transient failure not destructive.

### P08-T03 — Realtime protocol adapter implementation

Implement P00 decision, not an unverified replacement.

**Option A (strict SignalR compatibility):**
- Negotiate and handshake endpoints/framing/version as actual client uses; transports and serialization choices per baseline; authenticate and authorize connection and any invocation.
- Port hub method/event names, payload DTO, per-user/library targeting, group/subscription behavior, error, keepalive/ping/close, reconnect.
- Use protocol/client integration tests with supported `@microsoft/signalr` client. Where clients rely on Long Polling/SSE or MessagePack, implement/test those paths or get approved compatibility exception.
- Route event from worker to API process without exposing raw queue or private events; use chosen transport/inter-process event mechanism.

**Option B (approved client adapter change):**
- Small Angular notification adapter replacement that presents same interface/event semantics to UI components, using selected Nest WS/SSE.
- Test initial connect/auth, heartbeat/reconnect/resubscribe, fallback/state fetch, scoping, payload and error. Document external clients not SignalR-compatible and any migration guidance.
- Never label as wire parity merely because UI works.

Both:
- Resource limits on connections/message sizes/auth expiry, unsubscribe/disconnect cleanup, event delivery after commit, no sensitive logs/events.
- Queue state and UI state recovery after temporary outage: client reload or resync, no infinite spinner based solely on event.

**Acceptance:** actual UI sees scan/progress/job notifications, restricted users can't receive events, reconnect test reflects current state; external protocol requirement satisfied/approved exception recorded.

### P08-T04 — Concurrent reading + scanning

- Load fixture with mixed archive/images; start long scan and read pages for multiple users. Measure request p95, CPU, wall clock, RSS, event loop delay, DB lock errors/disk I/O. Limit workers/queue concurrency per workload.
- Verify no deadlocks, reading progress writes don't starve, no runaway temp/cache. Tests graceful worker/host shutdown.
- Compare baseline on same dataset/environment; initial triage NFR before final P12.

**Exit P08:** background jobs, watchers and realtime contract covered; worker recovery demonstrated; no fake job progress in UI.

---

## 15. PHASE P09 — Admin, user settings, operations và statistics

**Prerequisites:** P08 pass.

### P09-T01 — Settings and configuration surface

- Inventory settings UI/API by section: general/system, libraries, media/cover/cache, task schedule, user/preferences/reading profile, email/OIDC/provider, theme/localization and others present.
- Map persisted defaults, validation/enum/ranges, server restart requirement, config migrations, sensitive fields and export behavior. Keep config schema versioned.
- Implement read/update/reset endpoints with correct scopes (admin vs user). Mask/write-only secrets when returned. Ensure runtime responds to settings changes where baseline does; watchers/jobs/media cache may need reconfiguration.
- Permission and invalid value tests; verify actual UI forms and persisted values after restart.

### P09-T02 — Admin tools and maintenance

- Port system status/health/checks, logs/diagnostics, task list/trigger/status, cache cleanup/cover regeneration, media issues/report, backups management, server/version metadata if baseline has.
- Logs scoped to admin, redacted of credentials and sensitive filenames/paths when appropriate. Diagnostic zip/report does not accidentally include database secrets/media.
- Backup may include config/database/derived assets according to baseline; final backup/restore verification P12. Do not make backup by copying hot SQLite file without WAL-aware snapshot strategy.
- Task ID/name compatibility with UI; handle unsupported/unconfigured function explicitly, no success fake.

### P09-T03 — Statistics, history, profiles and ratings

- Port user/server reading statistics and histories, aggregates per user/library, date/timezone grouping, page counts/duration/status/rating/review/profile privacy/settings where local baseline supports.
- Ensure data calculations match golden sample, avoid division by zero, server-wide stats admin-only when applicable, normal user sees only own/authorized data.
- Implement user profile/visibility/share controls; history and deletion/privacy semantics per source.
- Distinguish locally available features vs external Kavita+ data, do not synthesize remote recommendations as if provider returned them.

### P09-T04 — Operational privacy and settings audit

- Handle telemetry settings per actual upstream. For fork, do not send telemetry to upstream or new analytics provider by inference, default disable outbound telemetry pending explicit operator choice; record as intentional behavior difference if baseline default differs.
- Review outbound URLs, credentials and configurable endpoints against SSRF/secret exposure. Preserve functional authorized integration without permitting arbitrary local-network requests from untrusted input.
- Audit every admin mutation policy and backup/restore privilege. No exposed private service ports.

**Gate G3 (M3):** core application and admin/settings/tasks/statistics + catalog flows verified for two users; background/realtime and data persistence stable; all F01-F11 core items mapped with verified status where phase coverage complete.

---

## 16. PHASE P10 — Specialized readers và integrations (full feature scope)

**Prerequisites:** G3 pass, format primitives from P04 and access from P03.

### P10-T01 — EPUB and PDF reader completion

- Inventory exact UI and external API flows for EPUB/PDF. Reuse P04 adapters and progress foundation; don't treat all books as comic pages.
- EPUB: metadata/spine/nav/assets/cover, internal resources and links, CSS/font handling, reading positions, TOC, bookmarks/annotations/highlights if source supports, reader settings. Verify isolation of active content and external fetches.
- PDF: direct file or page image rendering according to baseline, table of contents/bookmarks, page count/position, seek/range/navigation, annotations/features actually present.
- Local resources and content auth; sanitize/restrict path traversal/internal resource references and scripts. Unsupported/encrypted/corrupt books produce baseline-compatible error within safe bounds.
- Test retained Angular readers, resume across sessions, content downloads if allowed, all fixture formats; comparison against baseline expected media response.

**Acceptance:** EPUB and PDF complete workflows, permissions, persistence and reader settings; operation coverage recorded.

### P10-T02 — OPDS and third-party clients

- Enumerate baseline OPDS versions/feeds/routes, auth, catalogs, pagination/filter/collections, publication metadata, link types and acquisition links. Do not implement generic XML feed and call it full support.
- Implement actual protocol serialization and resource URLs/base path, ISO/date/content types, category/entry identity, user access enforcement.
- Test auth key/basic if used, feed parse by protocol-aware client and retrieval/read/download. No restricted entries through OPDS, invalid/revoked credentials denied.
- For REST clients, test representative official/third-party workflows via contract fixtures; external applications may need exact version behavior, not only frontend.
- Mark protocol items individually verified; use local client/test harness, not protected remote content.

### P10-T03 — Device sync (Kobo/KOReader and other baseline-supported protocols)

- Verify exact capabilities present; map device/user binding, endpoint contract, progress sync, IDs, archive→device format conversion (if required) and annotations/bookmark state.
- Choose compatible conversion tool such as upstream-used tool where permitted, run with secure subprocess/storage limits, verify output and license.
- Handle conflict resolution, incremental sync, expiration/revoke, offline/retry and per-user state. Preserve data identity needed by device.
- Use test client/harness or authorized physical device; if only mock transport tested, keep real integration status BLOCKED/NOT END-TO-END rather than claiming device certification.

### P10-T04 — OIDC và email integrations

- Finish OIDC flow using maintained standards-compliant library, state/nonce, redirect URI/base path, discovery, token validation (issuer/audience/signature), logout/linking/auto-provision/role sync as baseline.
- No unsolicited role elevation from claims; plan role mapping and account linking collision scenarios. Secrets encrypted/protected and not leaked via settings DTO.
- Local test identity provider or controlled test adapter plus actual protocol tests (valid/invalid issuer/state/nonce/expired/replayed token, disabled user).
- SMTP test server for invite/reset/notifications, link generation correct on reverse proxy; no real email sends in test by default.

### P10-T05 — External providers and Kavita+ boundaries

- Inventory outbound calls, features dependent on subscription/credential and local user connection data: metadata fetch, progress scrobble, recommendations/ratings/reviews/external provider behavior.
- Port authorized local integration logic using documented/observed allowed API contract; configure optional provider clients and mock response tests with deterministic failures, auth expiry, retry/rate limits/caching.
- Do not spoof subscription validation, bypass access controls, call illicit endpoints, or reconstruct undocumented remote backend. Do not transfer user credentials/config to service without authorization.
- When provider inaccessible, disable/not configured/error state consistent and visible. Record exact unverified capability and requirements for live test.
- Keep external subscriptions optional; core local library does not depend on provider for basic reading/scan.
- Retain distinctions between local metadata and external data/locks; don't clobber user manual edits.

### P10-T06 — Remaining feature sweep

- Review parity-manifest for all non-core capability groups, including theme/locale/user preferences, annotation/review/export/import/device features and other features discovered at P00.
- Map remaining operations into appropriate earlier module or P10 task; implement with tests. No unowned operation allowed.
- Validate premium/external exclusions are user-approved if not fully implementable; otherwise final gate blocked appropriately.

**Exit P10:** full open-source capabilities/protocol adapters in scope implemented and tested, external status explicit. UI integration still final P11. Do not mark complete until all actual clients in scope pass.

---

## 17. PHASE P11 — Angular Web UI integration và end-to-end feature walks

**Prerequisites:** P10 exit. UI smoke đã chạy từ P01; phase này hoàn tất all-flow verification.

### P11-T01 — Preserve existing Angular application

- Keep exact UI baseline source except necessary integration/config/rebranding already approved. No unrequested layout redesign or framework migration.
- Build from upstream package lock; use Angular/Node compatible version, dev proxy target base URL và production static build served by backend.
- Verify client DTO imports/HTTP interceptors, auth refresh, upload/download, relative URLs/browser routing, static assets, fonts/icons/localization, theme files, deep linking, reverse proxy subpath.
- Record any changed client abstraction, why, API ramifications. Use minimal diffs and no weakening authentication/error handling.
- If SignalR wire parity A chosen, keep original client and test. If B approved, change only notification adapter and related setup/tests.

### P11-T02 — Browser tests (Playwright)

Use actual browser and target backend, not mocked API, for required flows. Desktop + mobile viewport, two browser contexts with separate sessions.

| ID | Flow |
|---|---|
| UI-01 | First-run, admin login, logout/refresh, invalid credentials |
| UI-02 | Create/edit library, roots/type, scan, event status and errors |
| UI-03 | Browse homepage/dashboard, search/filter/sort/pagination, series details |
| UI-04 | Read raw images and archive manga both directions, double-page/webtoon, next/previous |
| UI-05 | Progress/resume across sessions, mark read/unread, bookmarks/history |
| UI-06 | Metadata edit/lock, cover refresh, collections/reading list sorting, want-to-read |
| UI-07 | User management, role/library/age restriction, download allow/deny |
| UI-08 | EPUB/PDF complete reader flow and progress, supported annotations if scope |
| UI-09 | Settings, task scheduling/manual trigger, logs/diagnostic/media issues, backup controls |
| UI-10 | External setup flows OIDC/OPDS/device/provider in applicable controlled environment |
| UI-11 | Deep link refresh, base path/proxy, mobile viewport, locale/theme/preferences |
| UI-12 | Reconnect when worker/API/network restarts; UI state recovery and no indefinite loader |
| UI-13 | All extra user-facing workflows discovered in manifest and assigned tests |

- Verify browser console/page errors, failed requests and network responses per flow. Expect legitimate errors only in negative tests, no unexplained 404/500 or schema mismatch.
- Compare screenshots/DOM where behavior/visible feature relevant; not a pixel-perfect benchmark unless requested. Retain existing functionality/responsiveness.
- Tests should fail if actual API returns placeholder empty data. Assertions include visible data from seeds and actual durable changes, not just page loads.
- Capture minimal evidence (test results, screenshots for key workflows, short network failure diagnostics with redaction).

### P11-T03 — API and client parity verification

- Run differential suite against pinned oracle. Review OpenAPI diff and unsupported operations, compare request/response behavior not just route count.
- Test external API clients selected in P00 and protocol tests P10. If any feature needs credential unavailable, show exact BLOCKED status and scope decision.
- Test clean production build on target using no .NET runtime backend, no upstream proxy. Upstream only oracle in testing.

**Gate G4 (M4):** all required UI workflows and wire/API compatibility tests pass; full local feature manifest verified or remaining lifecycle items P12/P13. No user-facing route backed by .NET in target. Approved differences documented, not hidden.

---

## 18. PHASE P12 — Data migration, packaging, deployment, security và performance

**Prerequisites:** G4 pass. Mục tiêu release candidate có thể cài đặt/khôi phục/reproduce.

### P12-T01 — Legacy database/state migration (non-destructive)

Migration là **một công cụ riêng chạy trên bản copy**. Không bao giờ set ORM synchronize vào DB gốc.

1. Determine upstream schema version and migration history from copy (read-only). Verify supported versions; reject unsupported source clearly.
2. Backup/consistent snapshot: stop source instance hoặc dùng SQLite consistent backup/online backup API phù hợp; bao gồm WAL state đúng cách, config và derived assets cần thiết. Không copy hot db file một mình.
3. Dry-run inspect source: tables, counts, FK/orphan/null/duplicate checks, paths, encrypted/hashed credentials, user/roles/catalog/progress/settings and other scope data.
4. Build deterministic mapping source entities → target entities, preserve identity when feasible, map root path separately (old→new host/mount), validate media files exist/access.
5. Import ordered parents/references then dependent data within explicit transactions/batches: libraries/roots, catalog/metadata, users/access, progress/bookmarks/history, reading lists/collections/preferences/settings, etc per actual schema. Migrate derived assets when meaningful; regenerate cache/thumbnails if safe.
6. Credentials: preserve password hash only if exact algorithm/version verification works. Otherwise required user reset flow approved. Rotate/revoke old sessions/auth keys as decided; never expose plaintext or silently default password. External tokens only with safe authorized transfer or reconnect.
7. Job queue ephemeral/in-flight jobs should be reconciled/quiesced, not blindly replay arbitrary jobs from Hangfire DB into BullMQ. Preserve task configuration and durable domain state; rebuild queue intentionally.
8. Repeat import dry-run no source modification. Reject partial/mismatched schema. Provide restart/resume or start fresh target behavior, no duplicates; importer never writes to source DB.
9. Verification report: counts per entity group, FK integrity, identity mapping, timestamps, samples metadata, progress, ACL and user workflow. Explain differences and unimported fields.
10. Production cutover separately after user approval; no real data migration during testing.

**Acceptance:** importer CLI/test with synthetic populated Kavita DB generated by oracle, two users/progress/metadata/bookmarks/collections and path relocation. Source checksum/snapshot unchanged, target constraints pass, migration report complete. If no legacy access needed, user may approve alternative fresh install + re-scan/limited state import; document not equivalent to full data migration.

### P12-T02 — Backup, restore, upgrade và disaster recovery

- Define persistent layout: DB, runtime config, uploads/derived assets/bookmarks, cache/temp and queue state. Separate media backup responsibility; backup neither caches blindly nor missing important state.
- Implement consistent backup generation, manifest/checksum/version, retention, admin access. Protect backup archives and credentials. Recovery procedure includes stopping/quiescing writers and rollback.
- Restore into empty isolated target; validate data counts, users/progress, metadata/settings/assets; test bad checksum/incompatible backup/version and insufficient disk.
- Upgrade target vA→vB via explicit migrations (mock second version/test migration fixture if first release). Back up before migration; rollback means restore appropriate DB/config, not just downgrade executable.
- Queue Redis persistence if selected: durable data volume, AOF/policy according to verified docs, noeviction, graceful shutdown, job reconciliation; document Redis-backup interaction. Do not expose Redis publicly.

**Acceptance:** tested backup→restore roundtrip, DB integrity and smoke; failure does not overwrite existing valid configuration; upgrade rehearsal reproducible.

### P12-T03 — Build and distribution

- Production build NestJS + Angular from pinned manifests, clean `npm ci`, typecheck/lint/unit/integration. Multi-stage Dockerfile installs only needed production runtime deps, exact Node base/tag or digest policy.
- Include native deps for Sharp/SQLite/archive/PDF conversion tools verified on target platform. Prefer unprivileged runtime user, correct UID/GID/file permissions, writable state directory and media mounts.
- Compose services: API, worker (if separate), Redis (if selected), media/config/DB volumes. Do not set exposed Redis/admin internal ports; loopback/default protected host binding for local installation; documented reverse proxy for public access.
- Healthcheck app + ready semantics; configurable port/base URL/timezone/mount roots/limits; graceful stop before restart. Keep upstream port 5000 default if compatible; allow target instance different local test port.
- Support bare/native Node deployment documented: Node LTS and runtime dependencies, env/config, media paths, run API + worker/queue service if selected. No promise of single-file executable parity without scope requirement.
- CI packaging: Linux amd64 mandatory default; Windows dev smoke, ARM/other packaging if required by G0 inventory; unsupported architectures clearly reported and approved if excluded.
- LICENSE/NOTICE/dependency license output, software inventory/SBOM if available tooling appropriate, build output checksum/release notes; keep GPL source/attribution obligations.

**Acceptance:** clean build and install on fresh isolated environment, health + real reading flow, persistence after container restart/recreate, no .NET backend binary/dependency in production target, no secret embedded in image/repo.

### P12-T04 — Security hardening verification

Use defensive tests against synthetic local fixtures. Prioritize real risk, not needless custom security scanner.

| Test family | Acceptance |
|---|---|
| Authentication | Invalid/expired/revoked credentials denied, no privilege escalation, setup not repeatable |
| Object-level authorization | IDOR across library/series/chapter/page/cover/download/bookmark/progress/metadata/admin/events all denied |
| Filesystem | Traversal, symlink escape, invalid UNC/root mapping, wrong file type, unsafe deletion prevented |
| Archive/image | ZIP slip, expanded-size/pixel/entry/time limits, encrypted/corrupt file, native decoder crash/error contained |
| XML/EPUB/PDF | Untrusted XML external entities disabled; resource resolution constrained; active content handling safe; no SSRF by default |
| API validation | DTO invalid/oversized payload, pagination limits, malformed auth inputs, injection/parameterized queries |
| Uploads (upstream assets only) | File type/size validation, path isolation, permission, cleanup; manga ingestion not silently added |
| Network/OIDC | State/nonce/token validation, safe redirect/proxy settings, no outbound credential leaks, rate/timeout controls |
| Realtime & jobs | Authentication, group/user targeting, bounded messages/job input, no unauthenticated worker action |
| Secrets/config/logs | No secrets in DTO/log/errors/fixture/repo; restricted file permissions; sensitive backup access |
| Dependencies | Audit project packages/container/native tools, known critical findings tracked and remediated or explicitly blocked |

- Review access control matrix from manifest, not just endpoints covered by UI.
- Use supported software-testing tools/skills if available and invoked by user/project; avoid adding unnecessary frameworks. Keep actual test output.
- High/critical unresolved exploitable security or data-loss issue blocks release. Do not waive merely because upstream exhibits it.

### P12-T05 — Performance, resource limits and workload benchmark

Benchmark target vs oracle at same dataset/hardware/network/config where comparable; separate cold vs warm cache, fresh vs incremental scan. If environment not representative, report limitations and do not convert toy measurements to production SLA.

**Proposed baseline workload (adjust at G0):**
- Fixture corpus: small correctness dataset + synthetic medium dataset (e.g. 50 series × 20 chapters × 20 pages, ~20,000 pages; generate files within available disk). Include image folders, archive variants, large but bounded webtoon images, EPUB/PDF samples.
- Benchmark on representative VPS profile chosen by user or documented local/container hardware. Note CPU/RAM/disk/storage, Node/.NET versions, workers, cache state.
- Workloads: first scan, unchanged incremental scan, add one chapter/series, forced rescan, concurrent readers (1/5/10/20 per environment), reading while scan, query/search/filter/pagination, progress writes, backup/restore.
- Collect p50/p95 latency and error rate for representative JSON/media API, first page time, scan wall time, CPU/RSS/disk IO/cache growth, Node event-loop delay, DB busy/lock failures, queue lag and recovery.
- Capture test fixtures hash / generator seed, exact command, warmup, repetitions (suggest ≥3) and raw logs. Avoid comparing different image conversions/workloads.
- Initial NFR proposals (not measured values or promises): no unexpected 5xx/timeouts or security/data errors in correctness+load scenario; incremental scan processes only relevant changes; no unbounded memory/cache growth; target p95 and initial-scan time ideally within ~1.5x oracle for comparable operations, resource use consistent with deployment profile. If not, investigate and define justified project-approved budget instead of hiding regression. Report ratio per workload, not single synthetic throughput score.
- Tune after profiling: stream buffers, image concurrency, archive cache/lock, SQL batching/indexes, worker count, scheduler, query selected fields. Do not automatically adopt distributed storage/DB simply from synthetic result.

**Acceptance:** reproducible results with measured numbers and known limitations; no corruption/lock storm/unbounded resources; performance regressions investigated and accepted/fixed before release.

### P12-T06 — Operator documentation

Write concise runbook and README updates:
- Requirements and clean install/build/deploy.
- Create user/admin securely, configure Library path/types, data directories and external provider settings.
- Backup, restore, upgrade, migration dry-run, logs/health troubleshooting.
- Expected capability differences and migration cautions.
- Windows dev and Linux server procedure; public exposure reverse proxy/HTTPS guidance.
- Explicit no need for .NET operational runtime in target, other required native tools listed.

**Gate G5 (M5):** fresh install, durable state, backup/restore, migration dry-run, security/NFR evidence pass; target deployment scripts/containers usable. If migration from real user DB or live cutover requested, obtain confirmation separately.

---

## 19. PHASE P13 — Full parity audit, release readiness và handoff

**Prerequisites:** G5 pass.

### P13-T01 — Final contract & capability completeness

- Regenerate target OpenAPI and compare baseline. Verify every baseline operation method/path, schema/response/parameter/auth/media contract as scoped; list changes/deprecations/approved exceptions. Compare route count with inventory as indicator only, not parity proof.
- Reconcile parity-manifest: no UNMAPPED/PLANNED/IMPLEMENTED/BLOCKED within agreed scope; every VERIFIED has evidence. Approved exceptions require owner acceptance and exact impact.
- Check feature matrix F01-F15 + all newly discovered items, including non-OpenAPI protocols/jobs, settings, migration and UI consumers.
- Find unimplemented route handlers, TODO/FIXME relevant to scope, mock/stub/temporary bridges, upstream proxies and production hardcoded fixture data. Test-only mocks allowed; no production behavior fake.
- Ensure external optional integrations and premium surface report true configuration/availability/license, no false success.

### P13-T02 — Clean-room release candidate rehearsal

- New checkout of target candidate at exact commit, clean dependency install/build using lockfile. Start production Docker/native target with no source .NET server.
- Seed synthetic library from scratch, run all critical UI/API workflows, restart, backup/restore, archive/reader test and migration simulation if in scope.
- Re-run all test suites and compare pass counts, include failing/not run scenarios with explanation. No changing tests unless valid expected behavior tied to baseline/approved exception.
- Re-run license/secret scan, package audit and deployment security sanity. Final measure benchmark summary from P12.

### P13-T03 — Cutover plan (do not execute against real data automatically)

If user later authorizes replacing an existing instance:
1. Announce version and expected downtime; stop writes to old instance/producer, finish or quiesce jobs.
2. Backup and verify old DB/config/media references and restore ability.
3. Run migration importer on copy/dry-run; verify report and sample accounts/catalog/progress.
4. Start new isolated instance; smoke, permissions and reading checks.
5. Change reverse proxy/dns/port only when user authorizes; watch logs/health.
6. Rollback on failure: point traffic back to preserved old instance/data, avoid treating target writes as automatically compatible with old DB. If target accepted writes after cutover, reconcile them explicitly.
7. Keep original reference/source and backup until retention/acceptance, no destructive cleanup before separate approval.

For a fresh install, use only new config and media fixture/library path; no migration necessary to run.

### P13-T04 — Final handoff report

Include:
- Upstream SHA/tag and target SHA; toolchain versions, deployment configuration.
- Summary of feature/API/protocol parity with counts from manifest, not guessed.
- Tests executed, exact pass/fail/not-run, CI/log evidence, browser smoke, security findings.
- Migration/backup rehearsal and performance measurements.
- Known differences, external restrictions/tradeoffs, open issues and explicitly approved exceptions.
- Exact commands to install/run/upgrade and operator runbook location.
- Statement whether target truly runs independently without .NET backend.
- Suggested follow-up (P14) clearly separate.

**Gate G6 — Final Definition of Done:**
- [ ] All in-scope capabilities and operations verified or explicitly approved exception with test/behavior impact.
- [ ] Full backend NestJS runtime stand-alone; no production upstream proxy/sidecar.
- [ ] Angular UI and authorized external clients work for all in-scope flows.
- [ ] Functional/API/media/security/DB/event integration verification passes.
- [ ] No unresolved critical security, data loss, cross-user leak, destructive scan, invalid migration or severe stability blocker.
- [ ] Fresh installation, persistent state, backup & restore, migration dry-run, upgrades and release package tested.
- [ ] Benchmark evidence and deployment limits documented.
- [ ] GPL/third-party licensing, attribution, dependency and runtime requirements documented.
- [ ] Actual code/test artifacts and release commit identified; no false claim of full parity for untested features.
- [ ] User informed of all approved/remaining differences before declaring migration completed.

Only when G6 passes may Antigravity report full migration for the **agreed scope**. If external access or other blocker remains, report PARTIAL / BLOCKED with exact items and safe next steps.

---

## 20. PHASE P14 — Optional product-specific extensions (separate scope, after G6)

Chủ dự án muốn server riêng và có thể tích hợp Kannimy. Những điểm này không tồn tại hoặc không hoàn toàn có trong upstream. Không thêm tự động trong P00-P13, vì sẽ làm khó so sánh parity.

### P14-A — Metadata sidecar và raw folder ingest

- Nhận schema thật của Kannimy (series/chapter ID, title/descriptions, language, source/translated variants, page list/order, status, revisions).
- Design pluggable import adapter with JSON schema/version, validation, conflict handling, explicit precedence/lock behavior và migration.
- Support staging directory -> validate -> atomic publish -> trigger incremental scan. No partial chapters, duplicate identities or accidental overwrite.
- Preserve legacy Kavita format adapter separately. Test import/update/idempotency/page ordering/invalid sidecar.

### P14-B — Authenticated direct upload / publish API

- After user approves contract: endpoints for authorized producer/admin only, resumable/large file upload if needed, file limits and content/metadata validation, storage/path safety, quota and timeout, idempotency key and atomic finalize.
- Use upload staging, malware/untrusted archive defense, no arbitrary filesystem write; ensure scanner consumes only complete and authorized releases.
- Return durable publish receipt and job status, not fake completed before index. Test failure/retry/duplicate/cancel and ACL.

### P14-C — Kannimy integration

- Kannimy remains Python processing service; export adapter generates raw folder/metadata or CBZ/ComicInfo and delivers to storage/API.
- Server does not require OCR/LLM/GPU dependencies for reader. Integrate through documented versioned API, least-privilege producer token, retry-safe import and observability. Use user-authorized content only.

### P14-D — Public/guest reader, new UI, scaling

- Guest access is a separate product/security decision; design explicit published libraries/content, anonymous rate limiting, no access to private libraries/metadata/settings/backup, no reuse admin auth key. Test guest isolation.
- If new frontend requested, create design and API compatibility decision; do not rewrite UI during backend parity by default.
- Consider object storage/CDN/PostgreSQL/multi-replica only after actual workload/requirements justify. Keep storage/domain adapters replaceable, measure bottlenecks.
- New capabilities have separate acceptance gates and version; do not retroactively alter G6 evidence.

---

## 21. Test strategy tổng hợp và tiêu chí chứng minh

### 21.1. Test pyramid và trách nhiệm

| Loại test | Mục đích | Chạy khi nào |
|---|---|---|
| Unit | Parser, mapper, policy, page index, pure domain rules, helpers | Mỗi task thay đổi logic |
| Integration | DB migrations/transactions, filesystem/format adapters, queue, auth, storage cache | Module/phase |
| Differential contract | Cùng input với oracle và target, compare response/side effects sau normalization | API/behavior port từng module |
| E2E API | Real Nest app + DB + test media + worker; không mock domain | Milestone và CI |
| Browser E2E | Angular với backend thật, multiple roles, reader UI, events | Core vertical slice + UI phase + release |
| Protocol test | SignalR/changed event contract, OPDS/device/OIDC | Theo protocol capability |
| Security regression | Resource access, unsafe input, path/media/config và credential isolation | Mỗi phase liên quan; tổng hợp P12 |
| Load/reliability | Scan/reading concurrency, restart, backup/restore, limits | P08/P12 |
| Migration/release | Upstream snapshot importer, clean install, packaging, upgrade, rollback rehearsal | P12/P13 |

Không đặt một ngưỡng coverage phần trăm tùy ý thay cho feature/contract coverage. Có thể đo line/branch coverage và dùng để tìm vùng thiếu test, nhưng gate lấy **capability/operation evidence và critical behavior** làm chính.

### 21.2. Minimum behavioral acceptance matrix

Đây là danh sách test tối thiểu do planner xác định. Antigravity mở rộng bằng upstream tests và manifest thực tế, không chỉ hoàn thành các dòng dưới đây.

| Case | Scenario | Expected evidence | Task |
|---|---|---|---|
| T-001 | Fresh DB startup, first admin | initialized once, health/setup/login consistent | P01/P03 |
| T-002 | Valid/invalid/revoked/expired principal | matching status and no unauthorized access | P03 |
| T-003 | Library sharing restricted | direct series/chapter/cover/page/download denied | P03/P06 |
| T-004 | Age rating & unknown content | matching visibility/filter/permission | P03/P07 |
| T-005 | Concurrent setup or duplicate user | no duplicate admin/invalid state | P03 |
| T-006 | Archive raw page order | same page count and order, valid content | P04/P06 |
| T-007 | Manga decimal/range/special/vol parsing | same catalog hierarchy | P05 |
| T-008 | Image folder chapter/season/cover handling | correct grouping and pages | P05 |
| T-009 | Comic/Comic Flexible distinct conventions | matching series/volume/issue interpretation | P05 |
| T-010 | ComicInfo parser + fallback/precedence | expected metadata and title/group | P05 |
| T-011 | Metadata/cover manual lock + rescan | correct preservation | P05/P07 |
| T-012 | Localized names/duplicates/multi-root | matching entity grouping, no duplicates | P05 |
| T-013 | First / incremental / forced scan | records and unnecessary-work counts | P05 |
| T-014 | Rename/move with prior progress | ID/state semantics match baseline | P05/P06 |
| T-015 | Root missing/network failure/empty unsafe scan | no unintended catalog deletion | P05/P08 |
| T-016 | Repeated/concurrent scan requests | coalescing, consistent state | P05/P08 |
| T-017 | File update while scan/read | correct refresh, no corruption | P05/P08 |
| T-018 | Out-of-range/invalid page | correct error and bounded read | P06 |
| T-019 | Two users, progress and bookmarks | independent state and no leakage | P06 |
| T-020 | Read across restart/device | restore progress with expected position | P06/P10 |
| T-021 | Download role/stream/cancel | authorized download only, cleanup | P06 |
| T-022 | Search/sort/filter/paginate | match data and counts, no ACL leak | P07 |
| T-023 | Collections/read lists/reorder | persistence + visibility + ordering | P07 |
| T-024 | Invalid XML/archive/page inputs | bounded failure/no unsafe extraction | P04/P05/P12 |
| T-025 | Huge image/archive declared size | safe resource rejection/limits | P04/P12 |
| T-026 | Job failure, retry, worker kill/restart | no duplicate mutation, durable state | P08 |
| T-027 | Watcher/polling fallback & Off | behavior by mode and recovery | P08 |
| T-028 | Realtime auth, event, reconnect | scoped delivery and UI state resync | P08/P11 |
| T-029 | Admin settings/tasks/cache controls | persist and effect after restart | P09 |
| T-030 | EPUB/PDF read/resume/asset access | complete specialized reader flows | P10 |
| T-031 | OPDS feed/client download | valid protocol/auth/links, ACL | P10 |
| T-032 | Device sync | valid user/device/progress and protocol | P10 |
| T-033 | OIDC login/invalid callback/role mapping | standards flow + denied bad input | P10 |
| T-034 | External provider disabled/error/retry | honest state, authorized adapter | P10 |
| T-035 | Angular production deep link + all UI flows | actual browser success/no unexpected requests | P11 |
| T-036 | Legacy migration fixture | counts/identity/ACL/progress, source unchanged | P12 |
| T-037 | Backup, restore and upgrade | DB/config/media state preserved | P12 |
| T-038 | Scan + readers concurrency | measured p95/CPU/RSS/errors, no data loss | P12 |
| T-039 | Clean deployment without .NET | target health/auth/scan/reader works | P12/P13 |
| T-040 | Full API/protocol manifest | all verified or approved scope exceptions | P13 |

Test ID không nhất thiết là tên file test; có thể dùng tag hoặc mapping trong report, tránh viết duplicate cases. Nếu một upstream feature có nhiều operations, test per operation và workflow tương ứng.

### 21.3. Golden fixture corpus

Dùng script generator có seed hoặc file test do dự án sở hữu/public-domain hợp pháp:
- Library manga, comic, flexible comic, ảnh rời, book/ebook và PDF theo supported types.
- 2 library access levels và 3 test principals admin/limited/no-access.
- Filenames có chapter 1, 2, 10, 1.5, range, special, volume, season, Unicode Vietnamese/Japanese synthetic titles.
- Archives CBZ/CBR/CB7/CBT/ZIP/RAR/7z theo exact upstream support; nested entries, invalid metadata and corrupt entries, safe tiny adversarial files.
- ComicInfo fields title/series/localized/chapter/volume/summary/people/tag/genre/rating/status; metadata missing/partial/lock and cover variations.
- EPUB/PDF do tool/generator tạo, page counts, spine/assets/TOC và sample bookmark/position.
- Lexical/natural sorting, duplicate display name, multiple roots, filename/case/mtime and moved files.
- DB snapshot with users, roles, progress, history, bookmarks, collections, library settings, selected external test config; never actual secrets.

Lưu fixture inventory và hash khi cần differential benchmark. Không làm fixtures quá lớn trong Git; medium load corpus sinh tại runtime và cleanup sau test.

### 21.4. Evidence format mỗi milestone

Report ngắn trong PORT_STATUS:

```text
Milestone: M2 / Gate G2
Upstream SHA: ...
Target commit: ...
Tasks / capability IDs completed: ...
Tests run (command, environment, result): ...
Differential cases: verified / failed / not run
UI workflow evidence: ...
Known differences / blocked items: ...
Data safety changes: ...
Gate: PASS | FAIL | BLOCKED
Next phase / action: ...
```

Số liệu/test counts lấy từ actual outputs. "Test passed" không đủ nếu không có lệnh/code/log tương ứng. Không đính full secret-bearing logs; lưu path đến redacted evidence/CI.

---

## 22. Risk register và chiến lược giảm rủi ro

| Risk | Mức | Phase | Mitigation / điều kiện chặn |
|---|---|---|---|
| Baseline không pin / wiki và source lệch | Critical | P00 | Git SHA + spec digest + oracle matching; không port từ latest docs ngẫu nhiên |
| Scope "full migration" nhưng thiếu inventory | Critical | P00/P13 | Extract routes, non-REST, jobs, UI/protocol; manifest export, no unmapped |
| SignalR incompatibility | High | P00/P08 | Spike với actual client, strict gateway hoặc approved adapter; no fake websocket parity |
| Parser scanner khác semantics | Critical | P05 | Port upstream test cases, differential catalog, lock/deletion/rename fixtures |
| RAR/7z/PDF/EPUB native dependency/architecture | High | P00/P04/P10 | Spikes native/platform/license + fixture, explicit supported format |
| Authentication/identity C#→Node | Critical | P03/P12 | Verified password formats/reset strategy, permission matrix, token revoke |
| Cross-user/library content leakage | Critical | P03 onward | Central authz before media/cache, negative tests per operation |
| SQLite lock/business data race | High | P02/P08/P12 | Local DB, FK/WAL/busy timeout verified, small transactions, serialized writes/scans |
| Queue durability or duplicate jobs | High | P01/P08 | Persistent queue, idempotent job/recovery tests, scheduler authority |
| Scanner destructive delete when missing mount | Critical | P05/P08 | Separate absence vs unreachable, transactional snapshot/safeguard |
| Large images/archive resource exhaustion | High | P04/P12 | Decoder/size/time/concurrency limits, streaming, isolated temp/worker |
| OpenAPI schema alone misleading | High | All | Differential runtime + side effects + client workflow tests |
| User state or legacy ID lost | Critical | P12 | Copy-only importer, identity mapping, consistency counts, restore proof |
| Provider/private premium unavailable | High | P10/P13 | Authorized adapters/mocks for tests, report blocker, explicit scope decision |
| Native/ARM package support absent | Medium/high | P00/P12 | Platform inventory, package tests, approved deployment scope |
| Performance worse due CPU/event loop | High | P04/P08/P12 | Profile, narrow worker/native work, cache/index optimizations after evidence |
| GPL/dependency distribution obligations | High | P00/P12/P13 | Retain license/attribution, review bundled tools/redis distribution; no proprietary assumption |
| Scope creep (guest/upload/UI rewrite) | High | All | P14 separated; parity first; changes approved and tracked |

**Stop/ask conditions:** destructive change to real data; unresolved security/data-loss blocker; missing oracle; incompatible SignalR/client constraints; unavailable external credentials requiring live testing; required deployment/platform decision; incompatible license/dependency or requested public/private scope change. Do not stop for low-risk internal refactor that still meets contract.

---

## 23. Execution order for first Antigravity session

Recommended first instruction from owner (not automatic execution when reading):

> Đọc PROJECT_CONTEXT.md và KAVITA_TO_NESTJS_MIGRATION_PLAN.md ở root. Thực hiện P00 của plan để chốt baseline Kavita và các prerequisite kỹ thuật. Chưa bắt đầu port nghiệp vụ khi G0 chưa đạt. Giữ upstream source làm reference, chỉ mở các file cần xác minh theo task, không đọc toàn bộ codebase để onboarding. Lưu PORT_STATUS và bằng chứng thực tế. Báo kết quả G0, các blocker và những quyết định cần tôi xác nhận.

After G0 passes, continue according to next requested scope:
- For owner-controlled phase execution: "Tiến hành phase P01, P02, P03 theo plan đến G1. Chạy test thật, ghi evidence, dừng nếu gate fail hoặc có blocker cần quyết định."
- Or owner may authorize continuous execution through all gates: "Thực thi lần lượt P01–P13; không bỏ gate, không triển khai P14, chỉ hỏi khi gặp blocker/decision đã nêu."

Antigravity has latitude to organize ordinary source changes and test work. It must not silently shrink scope or invent parity. User decides material exceptions.

---

## 24. Technical references and version validation

Use actual upstream checkout and primary documentation first; these references assist targeted tasks, not a requirement to browse all links each phase.

- Kavita repo and license: https://github.com/Kareadita/Kavita
- Upstream OpenAPI: https://github.com/Kareadita/Kavita/blob/develop/openapi.json — snapshot local pinned SHA in P00; do not assume rolling develop matches release.
- Upstream development: https://github.com/Kareadita/Kavita/blob/develop/CONTRIBUTING.md
- Kavita scanner and folder watching: https://wiki.kavitareader.com/guides/scanner/ and https://wiki.kavitareader.com/guides/scanner/folder-watching/
- Raw images: https://wiki.kavitareader.com/guides/scanner/image/
- ComicInfo metadata: https://wiki.kavitareader.com/guides/metadata/comics/
- Kavita API, account and OPDS: https://wiki.kavitareader.com/guides/api/ , https://wiki.kavitareader.com/guides/admin-settings/users/ , https://wiki.kavitareader.com/guides/features/opds/
- More upstream references in PROJECT_CONTEXT.md.
- Node.js release lifecycle: https://nodejs.org/en/about/previous-releases — verify supported LTS and native dependencies at P00.
- NestJS first steps and HTTP adapters: https://docs.nestjs.com/first-steps and https://docs.nestjs.com/http/performance
- NestJS queues/scheduling: https://docs.nestjs.com/techniques/queues and https://docs.nestjs.com/application/task-scheduling
- NestJS testing/OpenAPI: https://docs.nestjs.com/fundamentals/testing and https://docs.nestjs.com/openapi/introduction
- TypeORM SQLite driver and migrations: https://typeorm.io/docs/drivers/sqlite/ and https://typeorm.io/docs/advanced-topics/migrations/
- Sharp docs: https://sharp.pixelplumbing.com/ and https://sharp.pixelplumbing.com/performance/
- BullMQ production considerations: https://docs.bullmq.io/guide/going-to-production
- SignalR JavaScript client: https://learn.microsoft.com/en-us/aspnet/core/signalr/javascript-client?view=aspnetcore-10.0
- SignalR Hub Protocol: https://github.com/dotnet/aspnetcore/blob/main/src/SignalR/docs/specs/HubProtocol.md
- SignalR Transport Protocols: https://github.com/dotnet/aspnetcore/blob/main/src/SignalR/docs/specs/TransportProtocols.md
- Angular compatibility: https://angular.dev/reference/versions — check actual Angular version and supported Node version for build.
- GNU GPL license: upstream LICENSE, https://www.gnu.org/licenses/gpl-3.0.html

## 25. Kết luận

Plan này đưa ra thứ tự triển khai và nghiệm thu có thể thi hành cho toàn bộ migration, nhưng không giả định rằng planner đã audit mọi class, DTO, dependency hay test trong codebase Kavita. Antigravity phải xác minh từ commit local ở P00 và source liên quan ở từng phase. Không có phase, test, benchmark hay migration nào được thực thi khi lập plan.

Giữ nguyên hai nguyên tắc: **parity trước, product-specific extensions sau; bằng chứng thực tế trước, tuyên bố hoàn thành sau**.
