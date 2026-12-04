# Proctoring data collection catalog

**Scope:** everything Examlytic *can* collect per student and per exam attempt, and every control that can lock a student's device during an exam. This document only lists signals and how to get them. Deciding what counts as cheating is out of scope; that is for the model built later on top of this data.

Created on 4 Dec 2026 from research, plus the pasted list of web-tracking signals (every item in that list is included below).

---

## 0. How to read this

**Where each signal comes from (column "Layer"):**

| Code | Layer | What it needs |
|---|---|---|
| **S** | Server / network edge (Supabase edge function, Netlify edge, or a proxy in front) | Nothing from the student; seen on every request |
| **B** | Browser JavaScript, passive | Nothing; runs silently on the exam page |
| **P** | Browser JavaScript, permission-gated | The browser shows a permission prompt (camera, screen, etc.) |
| **M** | Derived from media (webcam / mic / screen-share frames) | P first, then processing in the browser or server |
| **N** | **Native desktop agent** (a small app the student installs: Electron/Tauri/Rust; Windows + macOS + Linux) | An install, plus OS permissions (macOS: Screen Recording, Accessibility, Input Monitoring) |
| **E** | Browser extension (Chrome/Edge) installed for the exam | An install; sees tabs, other extensions, and can block navigation |

**Why the native agent matters:** a web page **cannot** see processes, other windows, overlays (Cluely-style), virtual machines, remote-desktop sessions or installed apps. All the research agrees that overlay tools are detected **outside the screen feed**, by inspecting processes, windows, audio devices and network activity on the machine ([getdusky](https://getdusky.app/blog/is-cluely-detectable/), [simplehire](https://simplehire.ai/blog/how-to-detect-ai-interview-copilots), [kopya](https://kopya.ai/en/guides/how-screen-capture-exclusion-works)). Everything marked **N** needs the agent.

**Already collected today** is marked ✅. Those events live in `exam_logs` / `exam_flags` and are sent through `logExamEvent` (`src/services/examActivity.js`).

**Data model suggestion (collection only):** for every attempt, store
1. one **device snapshot** at exam start (and again after a reconnect);
2. a **time-stamped event stream** for the whole attempt;
3. **periodic samples**, for example every 15 s with the heartbeat;
4. **media** (recordings).

Each row is keyed by `attempt_id`, `student_id`, `exam_id` and the time offset from `started_at`.

---

## 1. Identity and session

| Signal | Layer | How |
|---|---|---|
| ✅ Student id, email (verified Google login), name, class, roll no | S | Supabase Auth JWT + `public.users` |
| ✅ Exam id, attempt id, start / submit / last heartbeat times | S | `exam_attempts` |
| Auth provider, account creation date, last sign-in, number of sign-ins | S | `auth.users` (`created_at`, `last_sign_in_at`), the auth audit log |
| Google account hosted domain (`hd` claim) and profile picture URL | S | ID token claims |
| Session id / refresh-token family; number of concurrent sessions for the same account | S | Supabase sessions table / auth logs |
| Other accounts seen on the same device (same device fingerprint, different student) | S + B | Fingerprint hash from §4 stored per attempt |
| Other devices seen for the same account | S + B | Same |
| How the exam was reached (code entry, invite link, Referer) | S + B | Route + `document.referrer` + Referer header |
| Time between login → diagnostics → start | B | Timestamps per step |
| Reconnects / resumes of the same attempt (count, gap length, from the same device or not) | S + B | Heartbeat gaps + a fingerprint per resume |

## 2. Network-level (seen by the server)

| Signal | Layer | How / note |
|---|---|---|
| Public IP address (IPv4) | S | Request source IP, or `x-forwarded-for` / `x-real-ip` / `cf-connecting-ip` behind a proxy |
| IPv6 address | S | Same. If the student's OS uses EUI-64 addressing (without privacy extensions), the last 64 bits encode the **MAC address** of the network card. |
| IP → ASN, ISP name, connection type (residential / mobile / hosting / VPN / Tor), city / country | S | GeoIP + ASN databases (MaxMind GeoLite2, IPinfo, ip-api) + Tor exit-node list + VPN / datacenter IP ranges |
| Proxy usage | S | `Via`, `X-Forwarded-For`, `Forwarded` and `X-Real-IP` headers sent by the client; IP not matching the WebRTC IP (§3) |
| Change of IP during an attempt | S | Compare the IP on each heartbeat |
| Same IP for several students in the same exam | S | Group by IP per exam |
| TLS fingerprint (JA3 / JA4: cipher suites, extensions, curves, ALPN order) | S | Needs a TLS terminator that exposes it (Cloudflare `cf.botManagement.ja3Hash` / JA4, nginx module, Fastly). Distinguishes a real Chrome from automation / scripts / modified clients. |
| HTTP/2 fingerprint (SETTINGS frame, WINDOW_UPDATE, header order, pseudo-header order) | S | Akamai-style h2 fingerprint at the edge |
| TCP/IP stack fingerprint (TTL, window size, MSS, options order) → real OS guess | S | p0f-style passive fingerprinting at a server you control. Compare it with the OS in the User-Agent. |
| System uptime inferred from TCP timestamps | S | TCP timestamp option (TSval) slope, via p0f-style capture. Many modern OSes randomise the offset, so this is not always available. |
| Ephemeral source port numbers and their sequence | S | Socket source port; the pattern differs by OS / NAT |
| Round-trip time / latency per request, jitter | S + B | Server timing + `performance` timing on the heartbeat |
| Connection type, downlink speed, RTT, save-data | B | `navigator.connection` (`effectiveType`, `downlink`, `rtt`, `saveData`; Chromium only) |
| Online / offline transitions | B | `online` / `offline` events |
| DNS resolver used (DoH or not) | S | Needs a custom DNS-probe domain (unique subdomain per attempt, logged by your authoritative DNS) |

## 3. Local network (from the browser)

| Signal | Layer | How / note |
|---|---|---|
| Local network IP via WebRTC ICE candidates | B | `RTCPeerConnection` + `createOffer`. Modern browsers replace host IPs with **mDNS `.local` names**. Server-reflexive (STUN) candidates still reveal the **public IP even behind some VPNs / proxies**. Relay candidates are visible too. |
| Number and type of network interfaces seen by ICE (host / srflx / relay; IPv4 / IPv6) | B | Same |
| Open ports on localhost (active probing) | B | `fetch` / `WebSocket` / `<img>` to `http://127.0.0.1:<port>` and time the errors. **Chrome's Private Network Access** blocks many of these from public sites, so results are partial. Known ports of interest: remote-desktop helpers, local AI servers (Ollama 11434, LM Studio 1234), debugging ports (9222 Chrome DevTools), Electron app servers. |
| Local network services (LAN devices) | B | Same probing against `192.168.x.x` ranges. Heavily restricted by Private Network Access; the native agent (N) does this reliably. |
| All network interfaces, MAC addresses, Wi-Fi SSID / BSSID, VPN adapters, virtual adapters (VirtualBox / VMware / Hyper-V / TAP / WireGuard / Tailscale / ZeroTier) | N | OS APIs (`GetAdaptersAddresses`, `ifconfig` / `SCNetworkInterface`, `ip link`) |
| Active network connections per process (remote host, port, process) | N | `GetExtendedTcpTable`, `lsof -i`, `ss -tp`. Shows which apps talk to AI APIs (OpenAI, Anthropic, Groq, Deepgram, AssemblyAI) or to remote-desktop relays during the exam. |
| DNS queries made by the machine during the exam | N | ETW DNS client events (Windows), `log stream` (macOS), or a local DNS proxy |
| Hosts-file modifications, system proxy settings, PAC file | N | Read `/etc/hosts` / `C:\Windows\System32\drivers\etc\hosts` and the proxy settings |
| Bluetooth devices connected (earbuds, phones, keyboards) | N | OS Bluetooth APIs; the browser only sees `navigator.bluetooth.getAvailability()` |

## 4. Device / browser fingerprint (snapshot at start)

| Signal | Layer | How |
|---|---|---|
| HTTP User-Agent (browser brand, version, OS, device model) | S + B | Header + `navigator.userAgent` |
| UA Client Hints, low entropy: `Sec-CH-UA`, `Sec-CH-UA-Mobile`, `Sec-CH-UA-Platform` | S + B | Headers + `navigator.userAgentData.brands` / `.mobile` / `.platform` |
| UA Client Hints, high entropy: `Sec-CH-UA-Platform-Version`, `-Arch`, `-Model`, `-Bitness`, `-Full-Version-List`, `-WoW64`, form factors | S + B | Server sends `Accept-CH` (+ `Critical-CH`), or JS `navigator.userAgentData.getHighEntropyValues([...])` |
| `Accept`, `Accept-Language`, `Accept-Encoding`, `Referer`, `DNT`, `Sec-GPC` headers, header order | S | Request headers (the order fingerprints the client) |
| `Sec-Fetch-Site` / `-Mode` / `-Dest` / `-User` | S | Request headers (they show automation or unusual navigation) |
| `navigator.language(s)`, `navigator.platform`, `vendor`, `product`, `oscpu` (Firefox), `cookieEnabled`, `pdfViewerEnabled`, `doNotTrack`, `globalPrivacyControl` | B | Navigator properties |
| `navigator.webdriver` (automation flag), CDP / Puppeteer / Playwright / Selenium traces (`cdc_` variables, `window.__playwright*`, `__nightmare`, `callPhantom`, the stack-trace getter trick for an open DevTools / Runtime.enable) | B | Property checks |
| Headless browser traits (no plugins, `outerWidth` = 0, missing `chrome.runtime`, permissions-query inconsistencies) | B | Property checks |
| Time zone, locale, date offset | B | `Intl.DateTimeFormat().resolvedOptions()`, `new Date().getTimezoneOffset()`; compare with the IP geo |
| Screen resolution, available area (`availWidth` / `availHeight` → taskbar / dock size and position), colour depth, pixel depth | B | `screen.*` |
| Window inner / outer dimensions, `screenX` / `screenY` (window position) | B | `window.*` |
| Browser UI thickness (`outerHeight − innerHeight`, `outerWidth − innerWidth`) → toolbars, DevTools docked, side panels | B | Calculated |
| Device pixel ratio, zoom level | B | `devicePixelRatio`, `visualViewport.scale` |
| Screen orientation | B | `screen.orientation` |
| Multiple monitors: `screen.isExtended` | B | Passive boolean (Chromium) |
| Full list of displays (count, sizes, positions, primary, internal / external, refresh rate, scale) | P | Window Management API `getScreenDetails()` (permission "window-management", Chromium) |
| Colour gamut, HDR, contrast / reduced-motion / dark-mode preferences, forced colours | B | `matchMedia('(color-gamut: p3)')`, `(dynamic-range: high)`, `prefers-*`, `forced-colors` |
| Installed system fonts | P/B | Local Font Access `queryLocalFonts()` (permission, Chromium), **or** passively by measuring text width / height for a list of candidate fonts. Shows the OS, the installed software suites, and fonts some cheat tools bundle. |
| Font rendering measurements (sub-pixel AA, hinting) | B | Canvas `measureText` + rendered glyph hashes |
| Plugins and MIME types | B | `navigator.plugins`, `navigator.mimeTypes` (frozen lists in modern browsers, but they still differ for headless / old setups) |
| Browser extensions present | B / E | Web-accessible-resource probing (`chrome-extension://<id>/<file>` for known ids, such as AI helpers, screen readers and translators), DOM changes extensions make (injected nodes, attributes, styles, `MutationObserver`), changed globals / prototypes, extra CSS. **With an exam extension (E):** the full list through `chrome.management.getAll()`. |
| Canvas fingerprint (text + shapes + emoji + gradients → hash) | B | `toDataURL` / `getImageData` |
| WebGL vendor / renderer (`UNMASKED_VENDOR_WEBGL`, `UNMASKED_RENDERER_WEBGL`) → **real GPU model; "VMware SVGA", "VirtualBox", "llvmpipe", "SwiftShader", "Microsoft Basic Render" point to a VM, remote desktop or headless browser** | B | `WEBGL_debug_renderer_info` |
| WebGL parameters (max texture size, extensions, shader precision) and rendering output hash | B | `getParameter`, `getSupportedExtensions`, render-and-hash |
| WebGPU adapter info (vendor, architecture, device, description, features, limits) | B | `navigator.gpu.requestAdapter()` → `adapter.info` |
| Audio fingerprint (OfflineAudioContext oscillator + compressor output hash) | B | Web Audio API |
| Audio context sample rate, channel count, base / output latency | B | `AudioContext` properties |
| Hardware concurrency (CPU threads) | B | `navigator.hardwareConcurrency` (low values plus a VM GPU suggest a VM) |
| Device memory hint | B | `navigator.deviceMemory` (+ the `Sec-CH-Device-Memory` header) |
| JS heap limits | B | `performance.memory` (Chromium) |
| Touch support, max touch points, pointer / hover type | B | `navigator.maxTouchPoints`, `matchMedia('(pointer: coarse)')`, `(any-hover)` |
| Battery level, charging, time to empty | B | `navigator.getBattery()` (Chromium). A desktop without a battery vs a laptop; a VM shows a fake battery or none. |
| Storage quota / usage | B | `navigator.storage.estimate()`. Incognito has a small quota, so it also detects private mode. |
| Private / incognito mode | B | Quota trick, `webkitRequestFileSystem`, IndexedDB behaviour |
| JavaScript engine fingerprint (WebAssembly feature support, error message formats, `Function.prototype.toString` shapes, Math precision such as `Math.tan(-1e300)`) | B | Feature probes |
| Supported feature detection (CSS `@supports`, a list of JS APIs present or absent) | B | `CSS.supports`, `'x' in window` checks |
| Error code / message behaviour (stack-trace format, error text language) | B | Throw and inspect |
| CPU-bound operation timing (crypto / loop benchmarks) | B | `performance.now()` around fixed work. Shows the CPU class and throttling, and emulation (VMs are slower or jittery). |
| Memory task timing, I/O activity timing (IndexedDB / cache write timing) | B | Timed micro-benchmarks |
| Timer resolution / cross-origin isolation | B | `performance.now()` granularity, `crossOriginIsolated` |
| `Math.random()` output / PRNG state patterns | B | Sample outputs; the xorshift128+ state is recoverable from a few outputs in V8. A matching state across tabs/pages ties sessions together. |
| Multipart form boundary pattern | S | `Content-Type: multipart/form-data; boundary=` on uploads (format differs by browser) |
| CSS-only fingerprint (font detection with `@font-face` / `local()` fallbacks + background-image beacons, media queries hitting unique URLs) | S + B | Works even when JS is altered; the server logs which URLs were fetched |
| Speech synthesis voices list | B | `speechSynthesis.getVoices()` (reveals the OS and installed language packs) |
| Media devices list: count and kind of cameras / mics / speakers; **labels after the camera permission**: "OBS Virtual Camera", "ManyCam", "Snap Camera", "XSplit", "NVIDIA Broadcast", "Camo", "EpocCam", "DroidCam", "iVCam", "Continuity Camera" (iPhone); virtual audio such as **"BlackHole", "VB-Cable", "Soundflower", "Loopback", "VoiceMeeter"** (used by AI copilots to capture audio) | P | `navigator.mediaDevices.enumerateDevices()` + `devicechange` events |
| Camera track settings / capabilities (resolution, frame rate, facingMode, deviceId, groupId) | P | `track.getSettings()`, `getCapabilities()` |
| Gamepads, MIDI, HID, USB, Serial devices connected | P | `navigator.getGamepads()`, `requestMIDIAccess`, WebHID / WebUSB / Web Serial (prompted) |
| Clipboard permission state, notification permission, every permission state | B | `navigator.permissions.query({name})` for camera, microphone, clipboard-read, notifications, window-management, local-fonts, idle-detection, etc. |
| Browser sync / profile correlation across devices | S + B | The same Google account (sync) produces matching extension sets / fonts / settings on several devices; store the fingerprint hash per device per student |
| Session replay recording of the exam page (DOM snapshots + events) | B | rrweb or a similar recorder |

## 5. Stored state on the device

| Signal | Layer | How |
|---|---|---|
| First-party cookies | B / S | `document.cookie` + the `Cookie` header |
| localStorage / sessionStorage contents (keys from earlier attempts, other accounts' Supabase sessions) | B | Enumerate the keys on the Examlytic origin |
| IndexedDB databases / contents | B | `indexedDB.databases()` |
| Cache Storage, service workers registered | B | `caches.keys()`, `navigator.serviceWorker.getRegistrations()` |
| A persistent device id (a random id written on first visit to localStorage + IndexedDB + cookie + cache) | B | Write and read back. If it was cleared, that is a signal too. |
| Flash LSOs | — | **Not available**: Flash was removed from all browsers in 2021 |
| Tracking pixels / web beacons (page views, email opens of invite emails) | S | A 1×1 image URL per student / per email, logged on fetch (for the future email invites) |

## 6. Behaviour on the exam page (event stream for the whole attempt)

| Signal | Layer | How |
|---|---|---|
| ✅ Tab switch / visibility hidden | B | `visibilitychange` (`TAB_SWITCH`) |
| ✅ Window blur / focus (another app took focus, **including clicks on an overlay window**) | B | `blur` / `focus` (`WINDOW_BLUR` / `WINDOW_FOCUS`) |
| ✅ Fullscreen exit | B | `fullscreenchange` (`FULLSCREEN_EXIT`) |
| ✅ Copy / cut / paste | B | Clipboard events (`COPY_CUT_PASTE`) |
| ✅ Right click | B | `contextmenu` (`RIGHT_CLICK`) |
| ✅ Keyboard shortcuts | B | `keydown` with modifiers (`KEYBOARD_SHORTCUT`) |
| ✅ Back navigation | B | `popstate` (`BACK_NAVIGATION_BLOCKED` / `_AUTO_SUBMIT`) |
| Pasted **content** (length, text hash, the text itself, MIME types on the clipboard: text / HTML / image) | B | `paste` event `clipboardData` |
| Clipboard contents at exam start / periodically | P / N | `navigator.clipboard.readText()` (permission + focus); always with the agent |
| Copied content (what was selected and copied) | B | `copy` event + `getSelection()` |
| Text selection events (which question text was selected, its length) | B | `selectionchange` |
| Drag-and-drop of text / files into answer fields | B | `drop` / `dragover` |
| **Keystroke timing** (key-down / key-up times, dwell time, flight time, words per minute, backspace rate, pauses, bursts) | B | `keydown` / `keyup` with `performance.now()`. Keystroke-dynamics data for typing-pattern models. |
| **Keystroke content** typed per answer field (full typing history, not just the final answer, including deleted text) | B | `input` / `beforeinput` events with `inputType` (`insertText`, `insertFromPaste`, `insertReplacementText`, `insertFromDrop`, `deleteContentBackward`, …) |
| Input source type (a real keypress vs injected / synthetic) | B | `event.isTrusted`; `inputType` without a matching `keydown` points to IME / autofill / automation |
| IME composition events (typing via an input method / voice dictation) | B | `compositionstart` / `update` / `end` |
| Autofill / autocomplete used | B | `:autofill` CSS state + `inputType` |
| Answer-change history per question (every save with a timestamp, time to first answer, revisits) | B / S | Already saved via `save_student_answers_v1`; also store each version |
| Time spent per question; navigation order between questions | B | Question view enter / leave timestamps |
| Mouse movement path (x, y, t sampled), speed, acceleration, straightness, idle periods | B | `pointermove` (throttled) |
| Mouse leaving / entering the window (pointer going to another screen / overlay) | B | `mouseleave` / `mouseout` on `document`, with the exit edge and coordinates |
| Click patterns (positions, intervals, double clicks, clicks outside answer areas) | B | `pointerdown` / `click` |
| Scroll behaviour (speed, direction, reading pattern) | B | `scroll` / `wheel` |
| Window resize / move during the exam (window snapped half-screen next to another app) | B | `resize`; poll `screenX` / `screenY` / `outerWidth` |
| DevTools opened | B | Size-difference heuristics, `debugger` timing, the console getter trick |
| Print attempts / screenshots via the browser (Ctrl+P, PrintScreen key) | B | `beforeprint`, `keyup` for `PrintScreen` (the OS may swallow it) |
| Page-level text-to-speech / translation tools changing the DOM | B | `MutationObserver` on question text (Google Translate adds `<font>` tags and `translated-*` classes) |
| Idle state of the whole machine (user idle / screen locked) | P | Idle Detection API (`IdleDetector`, permission, Chromium) |
| CPU pressure on the system (heavy background apps such as a local LLM or screen-recording software) | B | Compute Pressure API `PressureObserver` (Chromium) |
| Page lifecycle: frozen / resumed / discarded, `pagehide` | B | Page Lifecycle events |
| Heartbeat gaps (laptop sleep, network drop, process paused) | S | ✅ Heartbeat every 15 s |
| Device-orientation / motion (a phone used as the exam device, or a device being moved) | B / P | `deviceorientation` / `devicemotion` (permission on iOS) |
| Speech / voice activity during the exam (the student talking or reading questions aloud) | M | Mic VAD (voice activity detection) in the browser |

## 7. Media-derived signals

| Signal | Layer | How |
|---|---|---|
| ✅ No face / multiple faces | M | Webcam + coco-ssd / MediaPipe (`NO_FACE_DETECTED`, `MULTIPLE_FACES_DETECTED`) |
| ✅ Looking away (head pose) | M | `LOOKING_AWAY` |
| ✅ Suspicious objects (phone, book, laptop) | M | coco-ssd (`SUSPICIOUS_OBJECT_DETECTED`) |
| ✅ Webcam + screen-share recording | P | Cloudinary upload; LiveKit live view |
| ✅ Screen share stopped, stream disconnected / reconnecting | P | `SCREEN_SHARE_STOPPED`, `STREAM_*` |
| Gaze direction (eye tracking: left / right / down sequences, off-screen gaze duration) | M | MediaPipe Face Mesh iris landmarks |
| Face identity match (same person at start vs during the exam vs a reference photo / ID card) | M | Face embeddings (e.g. face-api.js / InsightFace server-side) |
| ID card capture at start (photo + OCR of name / roll no) | P + M | Camera snapshot + OCR |
| Room scan video at start (360° camera sweep) | P | Recorded clip |
| Lip movement without the student's voice / with another voice | M | Mouth landmarks + mic VAD |
| Multiple voices / speaker count, background speech, a phone / earpiece voice | M | Mic → speaker diarisation / audio classification (YAMNet) |
| Audio events: keyboard typing sounds when the page saw no typing, notification sounds, paper rustle | M | Audio classification vs the page's own input events |
| Lighting changes / reflections in glasses (screen content reflected) | M | Frame brightness stats |
| Hands visible / hands out of frame for long | M | MediaPipe Hands |
| Earbuds / headphones visible | M | Object detection |
| A second-camera feed from a phone (side view of the desk) | P | Pair a phone through a QR code → second LiveKit publisher |
| Webcam is real vs virtual / looped (frozen frames, identical frame hashes, no sensor noise, perfect loop) | M + P | Frame-difference stats + device label (§4) |
| **Screen-share surface type**: whole monitor vs window vs tab; which monitor; the cursor visible | P | `getDisplayMedia` → `track.getSettings().displaySurface`, `cursor`, `logicalSurface`; reject anything other than `monitor` |
| Screen-share content analysis (OCR of other windows, chat apps, AI websites, overlays that **are** captured) | M | Periodic frames → OCR / classification |
| **A black or blank rectangle in the screen share where a window should be** (older Windows draw a black box for `WDA_MONITOR` windows) | M | Frame analysis ([kopya](https://kopya.ai/en/guides/how-screen-capture-exclusion-works)) |
| Screen-share resolution vs `screen.width/height` (shows scaling and a partial capture) | P + B | Compare |

## 8. Native agent: processes, windows and overlays (Cluely-type tools)

Cluely, Interview Coder, LockedIn AI, Final Round AI, Parakeet, Natively, Vysper, OpenCluely, Wingvox and similar tools are **separate desktop apps**, mostly Electron. They draw an always-on-top, transparent, often click-through window and call:
- **Windows:** `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)`;
- **macOS:** `NSWindow.sharingType = .none` (Electron: `setContentProtection(true)`).

This removes the window from screen shares and recordings ([Wingvox](https://github.com/PiyushAnand2006/Wingvox), [Ronil's clone](https://github.com/ron2k1/Ronils-Cluely-OPENSOURCE), [kopya](https://kopya.ai/en/guides/how-screen-capture-exclusion-works)). Screen recordings therefore can't see them; the agent must inspect the machine directly. Open-source detector for reference: [Honrly](https://github.com/niravrohra/Honrly-app), which scans processes on macOS / Windows.

### 8.1 Processes (Windows / macOS / Linux)
| Signal | How |
|---|---|
| Full process list: pid, parent pid, name, **full executable path**, command line, start time, user, CPU / memory use, number of threads | Windows: `CreateToolhelp32Snapshot` / WMI `Win32_Process`; macOS: `proc_listpids` + `proc_pidpath` / `sysctl KERN_PROCARGS2`; Linux: `/proc` |
| **For renamed executables (the name lies, these don't):** | |
| • File hash (SHA-256) of each executable | Hash the file at the path |
| • Code-signing identity: publisher / Team ID / certificate subject, signature valid or not | Windows: `WinVerifyTrust` + `CryptQueryObject`; macOS: `SecStaticCodeCheckValidity`, `codesign -dv` (Team ID, bundle id) |
| • Windows PE version info: **OriginalFilename**, InternalName, ProductName, CompanyName, FileDescription (these stay the same after a rename) | `GetFileVersionInfo` / `VerQueryValue` |
| • macOS bundle identifier, `CFBundleName`, `Info.plist` (SEB matches apps by bundle id for the same reason: [SEB macOS manual](https://safeexambrowser.org/macosx/mac_usermanual_en.html)) | `NSRunningApplication.bundleIdentifier` |
| • Electron / Chromium / Node fingerprint: `app.asar` next to the exe, `resources/`, `electron.asar`, Chromium DLLs (`ffmpeg.dll`, `libEGL.dll`, `v8_context_snapshot.bin`), command-line flags `--type=renderer` / `--type=gpu-process` child processes | Read the folder + child-process command lines |
| • `package.json` name / productName inside `app.asar` (the real app name even when renamed) | Read the asar header |
| • Loaded modules / DLLs / dylibs per process (AI SDKs, audio-capture libs, hook DLLs) | `EnumProcessModules`; macOS `vmmap` / dyld image list |
| • Process icon hash, window class name (§8.2) | |
| Processes using the microphone / system audio capture | Windows: audio session enumeration (`IAudioSessionManager2`); macOS: `kAudioProcessPropertyIsRunningInput` (macOS 14+), the orange mic indicator state |
| Processes using the camera | Windows: CapabilityAccessManager registry `ConsentStore\webcam` (`LastUsedTimeStart/Stop`); macOS: camera in use via CoreMediaIO |
| Processes holding the **Screen Recording / Accessibility / Input Monitoring** permission (macOS TCC) | Read the TCC database (`~/Library/Application Support/com.apple.TCC/TCC.db`, needs Full Disk Access) or query per app |
| Processes with global hotkeys / keyboard hooks (cheat overlays toggle with Cmd/Ctrl+B, Ctrl+Enter, etc.) | Windows: low-level hook detection (`SetWindowsHookEx` WH_KEYBOARD_LL users, via ETW / hook enumeration); macOS: event taps `CGGetEventTapList` |
| Processes making network connections to AI / speech APIs during the exam | §3 per-process connections + DNS log |
| Background services, launch agents / daemons, scheduled tasks, startup items | Windows: services + Run keys + Task Scheduler; macOS: `launchctl list`, `~/Library/LaunchAgents` |
| Recently launched apps, apps launched **during** the exam | Process start / stop notifications (Windows: WMI `__InstanceCreationEvent` / ETW; macOS: `NSWorkspace.didLaunchApplicationNotification`, Endpoint Security) |
| Installed applications list | Windows: Uninstall registry keys, Store apps; macOS: `/Applications` + LaunchServices; Linux: package manager |
| Browsers running besides the exam browser, and their open tab titles | Process list + window titles (§8.2) |
| Command-line tools / scripts running (python, node, curl, AutoHotkey, xdotool) and their arguments | Process command lines |

### 8.2 Windows and overlays
| Signal | How |
|---|---|
| Every top-level window: owner pid, process, title, class name, position / size, monitor, visible, minimised, z-order | Windows: `EnumWindows` + `GetWindowText`, `GetClassName`, `GetWindowRect`, `IsWindowVisible`, `GetWindowThreadProcessId`; macOS: `CGWindowListCopyWindowInfo` (`kCGWindowOwnerPID`, `kCGWindowLayer`, `kCGWindowBounds`, `kCGWindowAlpha`, `kCGWindowName`, `kCGWindowIsOnscreen`); Linux X11: `_NET_CLIENT_LIST` |
| **Capture-exclusion flag per window** | Windows: `GetWindowDisplayAffinity(hwnd)` → `WDA_EXCLUDEFROMCAPTURE` (0x11) / `WDA_MONITOR` (0x1); macOS: `kCGWindowSharingState` = 0 ([PR describing the checks](https://github.com/protocorn/Clippy-vision_RAN_BY_GROK_BOT/pull/28)). macOS caveat: a 0 can also mean the agent lacks Screen Recording permission, so record the permission state with it ([research repo](https://github.com/privateai0/macos-window-privacy-research), [Apple forum](https://developer.apple.com/forums/thread/760234)). |
| Topmost / always-on-top windows | Windows: `WS_EX_TOPMOST` in `GetWindowLongPtr(GWL_EXSTYLE)`; macOS: `kCGWindowLayer` > 0 (floating / status / screen-saver levels) |
| Transparent / layered windows, alpha value | Windows: `WS_EX_LAYERED`, `GetLayeredWindowAttributes`; macOS: `kCGWindowAlpha` < 1 |
| Click-through windows (mouse passes through) | Windows: `WS_EX_TRANSPARENT`; macOS: `ignoresMouseEvents` (inferred from layer + owner) |
| Tool windows hidden from the taskbar / Alt-Tab | Windows: `WS_EX_TOOLWINDOW`, `WS_EX_NOACTIVATE`; macOS: apps with `LSUIElement` / `.accessory` activation policy (no Dock icon) |
| Windows overlapping the exam window's rectangle | Compare the bounds with the exam browser window |
| Windows on other monitors / virtual desktops / Spaces | Monitor of each window; Windows `IVirtualDesktopManager`; macOS Spaces through the window list |
| Foreground-window history (which app had focus, when, for how long) | Windows: `SetWinEventHook(EVENT_SYSTEM_FOREGROUND)`; macOS: `NSWorkspace.didActivateApplicationNotification` |
| Screenshots of what the OS composites (the agent's own capture also misses excluded windows, so pair it with the flags above) | Windows Graphics Capture / DXGI duplication; macOS ScreenCaptureKit |
| Picture-in-picture windows (a video call in a floating window) | Window list (PiP class / title) |
| Accessibility clients reading the screen (screen readers, automation, AI agents that read text through accessibility APIs) | Windows: UI Automation clients; macOS: apps with the Accessibility TCC grant |

### 8.3 Machine environment
| Signal | How |
|---|---|
| **Virtual machine:** hypervisor CPUID bit and vendor string (VMwareVMware, VBoxVBoxVBox, Microsoft Hv, KVMKVMKVM), BIOS / SMBIOS vendor, model and serial, VM MAC prefixes (00:05:69, 00:0C:29, 08:00:27, 00:15:5D), VM drivers / services (vmtoolsd, VBoxService, vmmouse, Hyper-V integration), disk model, GPU name. SEB has a VM detector including Hyper-V ([SEB release notes](https://safeexambrowser.org/windows/win_release_notes_en.html)). | CPUID instruction; WMI `Win32_ComputerSystem` / `Win32_BIOS`; macOS `sysctl kern.hv_vmm_present`, `ioreg` |
| **Remote desktop / remote control:** RDP session (`GetSystemMetrics(SM_REMOTESESSION)`, session id ≠ console), running AnyDesk / TeamViewer / Chrome Remote Desktop / Parsec / RustDesk / VNC / Splashtop / Zoom remote control / Apple Screen Sharing processes and listening ports | API + process + port list |
| Screen-mirroring / casting active (AirPlay, Miracast, Chromecast tab cast) | Display list + processes |
| Displays: count, connected / disconnected during the exam, mirrored, virtual displays (dummy HDMI plugs, BetterDisplay / spacedesk / Duet / Sidecar / Luna) | Windows `EnumDisplayDevices` / DXGI outputs; macOS `CGGetActiveDisplayList`, `CGDisplayIsBuiltin`, display vendor / model ids |
| Virtual camera / audio **drivers installed**, not just in use (OBS VirtualCam, ManyCam, BlackHole, VB-Cable, Loopback, VoiceMeeter) | Device / driver enumeration |
| Input devices (multiple keyboards / mice, a remote HID, a USB KVM) | Raw Input device list; IOHID on macOS |
| USB devices connected / plugged in during the exam (storage, phones, capture cards) | SetupAPI / IOKit / `udev` events |
| Bluetooth devices (earbuds, phone paired) | OS Bluetooth APIs |
| OS name / version / build, architecture, hostname, logged-in user, other logged-in sessions, admin / root or not | Standard OS APIs |
| Hardware ids: motherboard / disk serials, MAC, CPU model, total RAM, machine GUID (Windows `MachineGuid`), macOS hardware UUID / serial | WMI / IOKit (a stable device id across attempts) |
| System uptime, last boot time, sleep / wake events during the exam | OS APIs + power notifications |
| Debugger attached to the agent / the browser, code-injection into the exam browser, the agent's own binary changed (tamper) | `IsDebuggerPresent`, signature self-check, module list of the browser process |
| Battery / power source, CPU / GPU load per process | OS APIs |
| Antivirus / security software, firewall state | WMI `SecurityCenter2`; macOS system extensions list |
| Time sync: the system clock vs the server clock (clock tampering) | Compare with the server time |
| Clipboard history / clipboard managers running (Ditto, Paste, Maccy, Windows clipboard history) | Process list + Windows clipboard history setting |
| Keyboard layout / input languages, accessibility features on (dictation, voice control, sticky keys) | OS settings APIs |
| Focus Assist / Do-Not-Disturb state, notifications received during the exam (count, source app) | Windows notification listener (`UserNotificationListener`, permission); macOS DND state |

## 9. Exam-browser extension (optional middle ground, Layer E)

Less power than the native agent, but no OS install; it runs in Chrome / Edge.

| Signal | How |
|---|---|
| All installed / enabled extensions (id, name, version, permissions, install type) | `chrome.management.getAll()` |
| Every tab / window open in the browser: URL, title, opened / closed / switched during the exam | `chrome.tabs`, `chrome.windows` events |
| Visits to AI sites during the exam (chat.openai.com, claude.ai, gemini, perplexity, chegg, brainly, …) | `chrome.webNavigation` / `webRequest` |
| Downloads during the exam | `chrome.downloads` |
| Displays, CPU, memory | `chrome.system.display`, `.cpu`, `.memory` |
| Idle state | `chrome.idle` |
| Screen-share source selection | `chrome.desktopCapture` |
| Proxy settings in use | `chrome.proxy.settings.get` |

## 10. Controls to lock the device during the exam

These are enforcement capabilities, listed so the collection side knows what each one can also log. Every action should be logged as an event (what was blocked or closed, when, and the result).

### 10.1 From the browser (no install)
- ✅ Fullscreen request + re-request; log each exit.
- ✅ Block the context menu, copy / cut / paste, selection, back navigation.
- Block keyboard shortcuts while in fullscreen: the Keyboard Lock API `navigator.keyboard.lock()` (Chromium) captures Esc, Alt+Tab-like keys inside the page. The OS still owns Ctrl+Alt+Del / Cmd+Tab.
- Require a **whole-monitor** screen share (`displaySurface: 'monitor'`, reject window / tab), keep it running, and log stops.
- Require `screen.isExtended === false` (single monitor) at the start and during the exam (log the changes). Optionally require the `getScreenDetails()` permission to list displays.
- Require the camera and mic; reject virtual-device labels; log device changes (`devicechange`).
- Block a second exam tab / window for the same attempt (`BroadcastChannel` / localStorage lock).
- Watermark the questions with the student id (visible + invisible) to trace leaked screenshots.
- Disable text selection on questions, and render questions into a canvas, which is harder to OCR / copy.

### 10.2 With the native agent (the real lockdown)
- **Pre-exam system check that blocks the start** until the agent reports:
  - no prohibited process (matched by hash / signer / OriginalFilename / bundle id / asar name, not only by file name);
  - **no window with capture exclusion, topmost + transparent or click-through flags** from a non-system process;
  - no VM, no remote-desktop session, one display, no virtual camera / audio device in use.
- **Close / kill prohibited processes** at the start and whenever one launches (SEB-style process monitor: it hides windows of non-permitted processes and closes prohibited ones; [SEB Windows manual](https://safeexambrowser.org/windows/win_usermanual_en.html)).
- **Make every window capturable or close it:** a third-party app can't remove another app's display affinity, so the option is to close the app or block the exam until it's closed.
- Kiosk mode: the exam runs in the agent's own locked browser window (Electron / WebView2 / WKWebView) that covers all displays; block Alt+Tab / Cmd+Tab / Win key / Mission Control / Task View / screenshot keys through keyboard hooks; macOS `NSApplicationPresentationOptions` (hide Dock / menu bar, disable process switching, disable force-quit).
- Disable / clear the clipboard at start and end; block clipboard managers.
- Block network traffic to everything except the exam backend, LiveKit and Cloudinary (a local firewall rule / per-app network filter); log blocked attempts.
- Turn on Do Not Disturb / disable notifications for the exam.
- Disable screen recording / screenshot tools (block Snipping Tool, Game Bar, QuickTime, `screencapture`).
- Detect and refuse sleep / lid-close; log power events.
- Integrity: the agent is signed, checks its own hash and reports a signed attestation token to the server with each heartbeat (the server rejects heartbeats without a valid token, so a fake or modified agent shows up).

---

## 11. When the student blocks or fakes the checks (tamper signals)

**Ground rule:** anything that runs on the student's machine can be blocked, edited or faked: browser JS, the extension, even the desktop agent. So a missing check is never treated as "nothing found". The **absence, delay, change or inconsistency of data is itself collected as a signal**, and the server, not the browser, decides what it expects to receive.

Ways a student can attack the collection, and what to collect for each:

| Attack | What gets collected / how it shows |
|---|---|
| **Blocks the telemetry requests** (ad blocker, uBlock rule, firewall, hosts file, DevTools "block request URL") | Send telemetry on the **same first-party origin and the same request** as answer saves and heartbeats (not a separate `/analytics` URL an ad blocker knows). The server records "heartbeat arrived without the telemetry block". Record every gap in the event sequence numbers. |
| **Stops the script / pauses it in the debugger / disables JavaScript** | Server-side heartbeat timer: no heartbeat → `TELEMETRY_SILENT` with its duration (✅ heartbeat exists; extend it to require the telemetry payload). Debugger pauses show up as timing gaps: `performance.now()` vs `Date.now()` vs the server time between beats, and `debugger`-statement timing. |
| **Edits the page's JS** (DevTools Local Overrides, a Tampermonkey userscript, a modified local copy, a proxy rewriting the bundle) | The collector reports **a hash of its own code** (`Function.prototype.toString` of key functions, and a hash of the loaded script text fetched again with `fetch(import.meta.url)`). The server compares it with the build hash. Content-Security-Policy with nonces + **CSP violation reports** (`report-to`) log injected scripts. Subresource Integrity on scripts. `document.scripts` / `MutationObserver` list unexpected `<script>` tags. |
| **Overrides browser APIs to return fake values** (e.g. `navigator.webdriver = false`, a fake `screen.isExtended`, `document.hidden` always false, `visibilitychange` swallowed, a spoofed WebGL renderer, fake `enumerateDevices` labels) | Collect **native-function integrity checks**: `Function.prototype.toString.call(fn)` must be `[native code]`, plus checks on the `toString` of `toString` itself; property descriptors (`Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver')`) must be native getters on the prototype, not own properties; prototype-chain checks. |
| Same, done more cleverly (patched in every frame) | **Cross-realm comparison:** read the same values from (a) the main page, (b) a fresh same-origin `<iframe>` created on the fly, (c) a **Web Worker** and (d) a Service Worker. Workers have their own `navigator`, `WorkerNavigator.userAgent`, `hardwareConcurrency`, `language`, and OffscreenCanvas / WebGL in a worker. Store all four; differences are collected as a signal. |
| Fakes the fingerprint (anti-detect browsers: Multilogin, GoLogin, AdsPower; spoofing extensions) | **Cross-layer consistency, stored side by side:** User-Agent vs Client Hints vs **TLS (JA3/JA4) and HTTP/2 fingerprints** vs the **TCP/IP OS guess** vs the WebGL GPU vs fonts vs the timezone and IP geo vs `navigator.platform` vs the OS-specific CSS / font rendering. These come from different layers; a spoofer usually fixes only some. |
| **Fakes the events** (scripts that dispatch fake `focus` / `visibilitychange`, or replay recorded mouse moves) | Collect `event.isTrusted` for every event; check that `keydown` / `input` pairs match; compare the answer text with the typed keystroke history (answer text that never appeared in keystrokes = pasted / injected, collected as a diff); the mouse-movement micro-noise statistics. |
| **Replays or forges telemetry requests** (sends fake "all clean" payloads directly to the API) | Each payload carries a **per-attempt sequence number + server-issued nonce + HMAC** with a session key delivered at the start (in obfuscated / WebAssembly code that rotates per build). The server stores rejected, duplicated, out-of-order and missing sequence numbers. Server-side rate checks: a payload every 15 s exactly, not more or fewer. |
| **Reverse-engineers the collector** | **Challenge-response:** at random times the server sends a small random "puzzle" that must be computed by the real collector code (for example: render this random canvas text and return its hash, measure these random fonts, read these properties in a worker). The server stores the answer, the response time, and whether it matches the fingerprint from the start. Rotate the collector code / obfuscation per deploy (or per attempt), so a fixed fake script breaks. |
| **Runs the exam in a modified or automated browser** (Puppeteer / Playwright / patched Chromium / Electron wrapper) | The automation traces in §4, `navigator.webdriver`, the CDP-detection trick (an `Error.stack` getter fires when DevTools / CDP serialises objects), the TLS / HTTP2 fingerprint not matching a real Chrome, missing browser-specific APIs, `window.chrome` shape. |
| **Opens DevTools** | DevTools detection (§6) + CDP trick + window-size difference + `debugger` timing. Collected as an event with its duration. |
| **Intercepts traffic with a proxy** (Burp, mitmproxy, Charles) to change responses | Agent: list the **installed root certificates** (a mitm CA in the trust store) and the system proxy settings; with certificate pinning in the agent, the agent reports pin failures. Browser: TLS fingerprint changes, extra latency, `Via` headers. |
| **Blocks permissions or revokes them mid-exam** (camera, screen, window management) | `permissions.query` + `onchange` events, track `ended` / `mute` events, ✅ `SCREEN_SHARE_STOPPED`, `WEBCAM_ACCESS_DENIED`. Every revocation is an event with a time. |
| **Covers / feeds a fake webcam or screen** (virtual camera, looping video, a share of a different window) | §7: device labels, frozen / looped frame hashes, `displaySurface`, the share resolution vs the screen size; the server also stores how many frames actually arrived through LiveKit. |
| **Disables or uninstalls the exam extension** | The page checks for the extension every heartbeat (message ping with a nonce); the server stores "extension missing since …". |
| **Kills, suspends, firewalls or fakes the native agent** | **Mutual heartbeats:** browser ↔ agent over a localhost WebSocket with a challenge each time, **and** agent → server directly. The server stores both streams; if one stops, it stops being "clean" and becomes a gap. The agent's server messages carry a **signed attestation**: its code-signing identity, its own binary hash, and where available hardware-backed attestation (Windows TPM / Device Health Attestation; Apple App Attest / DeviceCheck on macOS 11+). The agent reports debugger attachment, injected modules, being run in a VM and changes to its own files. |
| **Runs the agent's checks on another machine / a VM while using a different machine** | Tie both together: the agent and the browser report the same nonce + the same public IP + matching displays / GPU / hardware ids; the agent takes its own screenshot (with the hash sent to the server) that must match what the browser screen share shows at the same moment. |
| **Changes the system clock** | Each payload stores client time, `performance.now()` and server receive time; drift and jumps are collected. |
| **Clears storage / uses incognito to reset the device id** | §5: the persistent id disappearing between attempts is stored; incognito detection; the fingerprint still matches the old device. |

**What the server stores for tamper signals (per attempt):**
- telemetry coverage: % of the expected heartbeats received with a complete payload, and the gap list;
- sequence-number gaps, duplicates and HMAC failures;
- the collector code hash per payload vs the expected build hash;
- native-function and property-descriptor check results;
- cross-realm differences (main / iframe / worker / service worker);
- cross-layer fingerprint differences (UA / Client Hints / TLS / HTTP2 / TCP / WebGL / fonts / IP);
- challenge-response results and response times;
- CSP violation reports;
- DevTools / debugger / automation events;
- permission revocations and media-track endings;
- extension and agent presence pings, agent attestation results, root-certificate and proxy findings;
- clock drift.

**The browser itself can never be fully trusted.** Therefore the server is the authority: answers can only be saved together with a valid telemetry token, the exam can only start after the server has received a complete start snapshot (and an attested agent report when the exam requires the agent), and every missing piece is written down with its time.

## 12. Per-attempt record to save (summary of what to store)

1. **Start snapshot:**
   - identity + session (§1);
   - network (§2–3);
   - full browser / device fingerprint (§4);
   - stored state (§5);
   - agent report (§8.3 environment, process list, window list, installed apps, displays, devices);
   - extension report (§9);
   - permission states;
   - lockdown check results (§10);
   - tamper checks (§11).
2. **Event stream** (timestamp + offset from the start for each): every event in §6, the media events in §7, and agent / extension events (process start / stop, window created, focus change, device / display change, network connection, blocked action).
3. **Periodic samples**, every 15 s with the heartbeat:
   - IP;
   - focus app;
   - window list diff;
   - process list diff;
   - CPU pressure;
   - display / device state;
   - typing / mouse aggregates.
4. **Media:** webcam recording, screen recording, optional phone side-camera, audio, ID / room-scan clips, sampled frames.
5. **End snapshot:** the same as the start, so changes during the exam can be compared.

## 13. Notes on collecting this data
- **Consent and law:** collecting device, behavioural and biometric (face / voice / keystroke) data needs a clear notice and the student's consent before the exam, a stated retention period, and access / deletion on request. In India this is the DPDP Act 2023; GDPR applies to EU students. Keystroke *content* and clipboard text can contain personal data outside the exam.
- **Browser support:** many §4 / §6 APIs are Chromium-only (Client Hints, Window Management, Local Fonts, Idle Detection, Compute Pressure, Keyboard Lock, `performance.memory`). Record which APIs existed, so a missing value isn't mistaken for a signal.
- **Limits documented by the sources:**
  - capture-exclusion flags are not a guarantee, and on macOS the sharing state needs the agent's Screen Recording permission to be read ([Microsoft docs](https://github.com/MicrosoftDocs/sdk-api/blob/docs/sdk-api-src/content/winuser/nf-winuser-setwindowdisplayaffinity.md), [Apple forum](https://developer.apple.com/forums/thread/760234));
  - process-name matching alone is defeated by renaming, which is why §8.1 also collects hashes, signers and internal names ([HN discussion of Honrly](https://hnshowcase.com/post/48583421/cluely-is-easily-detectable-detector-source-code));
  - a browser alone has limited visibility into displays, VMs and remote sessions ([proctorlink](https://proctorlink.com/knowledge/what-browser-proctoring-can-detect), [proctorly](https://proctorly.ai/guides/what-can-proctoring-detect/)).
- **Not available today:** Flash LSOs; MAC addresses from a browser (only through IPv6 EUI-64 when the OS doesn't use privacy addresses, or through the agent); reliable local-port probing from a public site in Chrome (Private Network Access).

## Sources
- [Wingvox (Cluely alternative, uses WDA_EXCLUDEFROMCAPTURE)](https://github.com/PiyushAnand2006/Wingvox)
- [Ronil's Cluely clone (SetWindowDisplayAffinity)](https://github.com/ron2k1/Ronils-Cluely-OPENSOURCE)
- [Keugene11/cluely](https://github.com/Keugene11/cluely), [MrBri-an/Cluely reverse-engineered](https://github.com/MrBri-an/Cluely---reverse-engineered), [OpenCluely](https://opencluely.vercel.app/), [Natively](https://github.com/BrdgAI/Natively), [Vysper](https://github.com/varun-singhh/Vysper), [Cluely-Clone](https://github.com/Hammamabdelmajed/Cluely-Clone), [interview-copilot topic](https://github.com/topics/interview-copilot)
- [Honrly (open-source detector, process scanning)](https://github.com/niravrohra/Honrly-app), [Honrly story](https://honrly.com/story), [HN Showcase: Cluely is easily detectable](https://hnshowcase.com/post/48583421/cluely-is-easily-detectable-detector-source-code)
- [SimpleHire: detecting AI interview copilots](https://simplehire.ai/blog/how-to-detect-ai-interview-copilots), [Getdusky: is Cluely detectable](https://getdusky.app/blog/is-cluely-detectable/), [Tendent](https://www.tendent.ai/blog/stop-building-a-better-cheating-detector-redesign-the-interview-so-cheating-stops-helping)
- [Microsoft SetWindowDisplayAffinity docs](https://github.com/MicrosoftDocs/sdk-api/blob/docs/sdk-api-src/content/winuser/nf-winuser-setwindowdisplayaffinity.md), [Kopya: how screen-capture exclusion works](https://kopya.ai/en/guides/how-screen-capture-exclusion-works), [Clippy PR: honoring capture opt-out signals](https://github.com/protocorn/Clippy-vision_RAN_BY_GROK_BOT/pull/28)
- [macOS window privacy research](https://github.com/privateai0/macos-window-privacy-research), [Building a (kind of) invisible mac app](https://pierce.dev/notes/building-a-kind-of-invisible-mac-app), [ScreenCaptureKit on Sonoma](https://nonstrict.eu/blog/2023/a-look-at-screencapturekit-on-macos-sonoma/), [Apple forum: content protection](https://developer.apple.com/forums/thread/760234), [xcap window capture](https://deepwiki.com/nashaofu/xcap/4.2.2-window-management-and-capture), [Screen recording permissions](https://www.ryanthomson.net/articles/screen-recording-permissions-catalina-mess/)
- [Safe Exam Browser Windows manual](https://safeexambrowser.org/windows/win_usermanual_en.html), [SEB macOS manual](https://safeexambrowser.org/macosx/mac_usermanual_en.html), [SEB Windows release notes](https://safeexambrowser.org/windows/win_release_notes_en.html), [Exam_Platform lockdown PR](https://github.com/JyothirmayuduS/Exam_Platform/pull/8)
- [Proctorly: what proctoring can detect](https://proctorly.ai/guides/what-can-proctoring-detect/), [Proctorly: remote desktop](https://proctorly.ai/guides/remote-desktop-cheating-detection/), [Proctorly: lockdown bypass detection](https://proctorly.ai/guides/lockdown-browser-bypass-detection/), [Proctorlink: browser proctoring limits](https://proctorlink.com/knowledge/what-browser-proctoring-can-detect), [Constructor secure browser](https://constructor.tech/products/learning/proctor/secure-browser), [ScreenComply](https://screencomply.ai/guides/how-does-online-proctoring-work)
