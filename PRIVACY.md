# Privacy Policy for Language Player for Netflix

**Last updated:** 2026-12-13

Language Player for Netflix is a browser extension designed for language learning while watching videos on Netflix. This policy explains what data the extension accesses, how it is stored, and when any data leaves your device.

## 1. What Data Is Stored Locally

The extension stores the following data **locally on your device only** (using your browser's local extension storage `chrome.storage.local` and `localStorage`):

- **Subtitle & UI preferences**: Selected primary/secondary subtitle languages, font size, color, shadow, background opacity, vertical position, custom keyboard shortcuts, AI Chunk Mode toggle, rewatch prompt preference, search tab preference, and footer stats display mode.
- **Subtitle bookmarks**: Per-episode hashed identifiers of subtitle lines you explicitly star/bookmark (LRU max 200 episodes).
- **Cached AI sync offsets**: Per-episode subtitle timing offset values (in seconds) computed by the optional AI Auto-Sync feature.
- **Cached chunk analysis**: Per-episode compact linguistic chunk metadata (phrasal verbs, idioms, definitions, user-added/removed chunk edits) computed by the optional AI Chunk Mode feature (compact LRU up to 200 episodes / 7.5 MB budget) to avoid redundant API requests.
- **Gemini API keys (optional)**: Only if you choose to enter your own Google Gemini API key(s) for AI Auto-Sync and/or AI Chunk Mode.
- **Session tab ID (`chrome.storage.session`)**: A temporary browser tab ID used only to reuse a single Google Search tab during the current browser session when Chunk Mode search tab reuse is enabled. Cleared automatically when the browser closes.

No personal profile, account credentials, browsing history, analytics, or tracking telemetry are collected by the developer.

## 2. When Data Leaves Your Device (Optional Features Only)

By default, **all core features (dual custom subtitles, side panel transcript, search, bookmarks, hotkeys, built-in offline chunk dictionary) run 100% locally in your browser** without transmitting data to any external server.

External network requests occur **only** when you explicitly configure or trigger one of the following optional features:

1. **Optional AI Auto-Sync (`generativelanguage.googleapis.com`)**:
   - Disabled by default. Requires you to enter your own Google Gemini API key.
   - When triggered during Netflix playback, the extension captures a short (~8.5-second) audio sample from the active Netflix tab and sends it together with nearby subtitle text directly from your browser to Google's official Gemini API to align subtitle timing. The audio sample is discarded from memory immediately after analysis and is never stored on disk or sent anywhere else.
2. **Optional AI Chunk Analysis & `Alt`/`Option` Word Lookup (`generativelanguage.googleapis.com`)**:
   - Disabled by default. Requires you to enable AI Chunk Mode and enter your own Gemini API key.
   - When active on English subtitles, a sliding window (~60 subtitle lines) or a single word plus its subtitle sentence (on `Alt`/`Option` + hover) is sent directly from your browser to Google's official Gemini API to extract learning chunks and concise English definitions.
3. **Google Search / Image Lookup (`www.google.com`)**:
   - Triggered only when you explicitly click a `means` or image icon inside a chunk hover popup, or choose the right-click "Search Google Images" context menu item.

Data sent to Google's Gemini API is governed by Google's API Terms of Service and Privacy Policy.

## 3. Permissions Usage

- `storage`: Persist your subtitle styles, hotkeys, bookmarks, optional API keys, and per-episode sync/chunk caches locally.
- `sidePanel`: Display the transcript, style, hotkeys, and API panels alongside Netflix.
- `tabs`: Scope the side panel to Netflix tabs, open/reuse an adjacent Google Search tab on user click, and abort pending chunk requests when a tab closes.
- `tabCapture` & `offscreen`: Capture an 8.5-second audio sample strictly while running optional AI Auto-Sync.
- `contextMenus`: Provide the optional right-click "Search Google Images" menu for selected text on Netflix and the Side Panel.
- Host permissions (`https://www.netflix.com/*`, `https://*.nflxvideo.net/*`, `https://generativelanguage.googleapis.com/*`): Read Netflix subtitle tracks on Netflix watch pages and send optional user-initiated requests directly to Google's Gemini API.

## 4. Data Sharing & Third Parties

The developer does **not** operate any backend server and does **not** sell, rent, or transfer user data to any third party.

## 5. Data Retention & Deletion

You remain in full control of all locally stored data:
- Clear all bookmarks for an episode via `Option`/`Alt` + click on the star filter button.
- Clear episode or all chunk caches anytime in `[API] > [AI Chunk]`.
- Remove stored Gemini API keys anytime by clearing the input and clicking **Save** in the `[API]` tab.
- Uninstalling the extension deletes all locally stored extension data immediately.

## 6. Policy Updates

If this policy is updated, the revised version will be posted in this repository with an updated "Last updated" date.

## 7. Contact

For privacy questions or support, please contact: **stockerman7@gmail.com** or open an issue at https://github.com/stockerman7/language-player-for-netflix/issues.

---

# 개인정보처리방침 (한국어 요약)

**최종 수정일:** 2026-12-13

- **로컬 저장 전용**: 자막 스타일 설정, 단축키 설정, 에피소드별 북마크(최대 200편), AI 싱크 보정값, 에피소드별 컴팩트 청크 분석 캐시(최대 200편 / 7.5MB 예산), 그리고 사용자가 선택적으로 입력한 Gemini API 키는 오직 사용자의 브라우저 로컬 저장소(`chrome.storage.local`)에만 보관됩니다.
- **개발자 서버 미운영**: 개발자는 어떠한 개인정보·시청 기록·분석 로그도 수집하거나 별도 서버로 전송하지 않습니다.
- **선택 기능 사용 시 외부 전송**:
  - **AI 자동 싱크(기본 OFF)**: 사용자가 본인의 Gemini API 키를 등록하고 실행한 경우에만 현재 Netflix 탭의 8.5초 음성 샘플과 인근 자막 텍스트가 Google 공식 Gemini API(`generativelanguage.googleapis.com`)로 직접 전송되며, 분석 직후 메모리에서 즉시 폐기됩니다.
  - **AI 청크 분석 및 `Alt`/`Option` 단어 뜻 조회(기본 OFF)**: 사용자가 AI 청크 모드를 켜고 본인의 청크용 Gemini API 키를 등록한 경우에만 현재 재생 구간 인근 대사(약 60줄) 또는 `Alt`/`Option`으로 조회한 단어와 해당 문장이 Google 공식 Gemini API로 직접 전송됩니다.
  - **Google 검색 열기**: 사용자가 팝업 내 `means`/이미지 검색 아이콘을 클릭하거나 우클릭 이미지 검색 메뉴를 선택한 경우에만 Google 검색 탭이 열립니다.
- **데이터 삭제**: 북마크 전체 삭제(`Option/Alt + 클릭`), `[API] > [AI 청크]` 탭의 `다시 청크 분석` / `전체 캐시 초기화`, `[API]` 탭에서 키 삭제, 또는 확장 프로그램 제거 시 로컬 데이터가 즉시 삭제됩니다.
- **문의**: `stockerman7@gmail.com` · https://github.com/stockerman7/language-player-for-netflix/issues
