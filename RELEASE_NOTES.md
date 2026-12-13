# Release notes

## 0.1.0 — 2026-12-13

First MVP release.

- Responsive browser interface for uploading and launching a Windows `.exe`.
- Runs each app in a disposable, network-isolated Docker container (1 CPU, 2 GB memory, 128 processes) and streams its desktop with noVNC.
- Password-protected session API, upload size limit, CPU/memory/process limits, and two-hour automatic cleanup.
- Wine provides DirectX compatibility translation; Vulkan/VKD3D libraries are included for supported workloads.

### Limitations

- Requires a dedicated Linux x86_64 server with Docker; the app is not hosted publicly by this release.
- DirectX support is compatibility-layer based, not native. Graphics acceleration and DX12 compatibility depend on the host GPU/driver and are not guaranteed.
- Containers have no internet access; applications that require online activation, multiplayer, or network access will not work.
- Only one active session is supported. This MVP is not designed for multi-tenant or untrusted public use.
