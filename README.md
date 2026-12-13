# WindowEmulator Web

A browser-based, single-user Windows app sandbox. Upload an `.exe` and use its remote desktop from a phone, tablet, or computer.

## Project page

The static introduction and setup guide is in `docs/`, with an automated Pages deployment workflow. GitHub Pages is not enabled for this repository yet, so the public URL is not live. To enable it, the repository owner must make this repository public (or use a GitHub plan that supports Pages from private repositories) and select **Settings → Pages → Build and deployment → GitHub Actions**. The next workflow run publishes <https://zarcan007.github.io/windowemulator-web/>. This page hosts documentation only; the EXE runner and session API must run on your own Docker-enabled Linux server.

## Requirements

- A dedicated Linux x86_64 host with Docker Engine and Docker Compose.
- A long, unique `APP_PASSWORD` (at least 16 characters).
- For internet access, a domain and HTTPS reverse proxy. Do not expose port 8080 directly.

## Run

```sh
cp .env.example .env
# Set APP_PASSWORD to a long random value and HOST_DATA_DIR to an absolute host path in .env.
mkdir -p sessions
HOST_DATA_DIR="$(pwd)/sessions" docker compose build web
docker build -t windowemulator-runner:0.1.0 -f runner/Dockerfile runner
HOST_DATA_DIR="$(pwd)/sessions" docker compose up -d
```

Configure `HOST_DATA_DIR` in `.env` to the absolute path of the `sessions` directory, then run the two Compose commands above with that same path. Configure the HTTPS reverse proxy to forward to `127.0.0.1:8080`. WebSocket upgrades must be enabled for the remote desktop connection. The app binds to loopback by default. Keep the host and Docker daemon dedicated to this app.

## DirectX and compatibility

Wine translates many Direct3D/DirectX calls rather than providing native Windows DirectX. WineD3D, Vulkan/Mesa, and VKD3D libraries are included. Compatibility varies by application; DX12 and hardware-accelerated graphics require suitable host-side Vulkan/GPU support. The default container uses software rendering and may be slow. This is not a gaming-performance guarantee.

## Security and known limitations

- The Docker socket grants the web service extensive control over its host. Run this only on a dedicated, patched machine; do not use a shared host.
- The password protects session APIs. Put the service behind HTTPS, use a unique secret, and do not share access publicly.
- Uploaded programs run as a non-root user in an ephemeral container with no network, dropped capabilities, read-only root filesystem, and resource limits. Container isolation is not a substitute for a virtual machine when handling hostile software.
- Each session is limited to 1 CPU, 2 GB memory, and 128 processes; allow at least 2 GB of free memory on the host for the runner.
- One active session at a time; each session expires after two hours. Uploaded files and the container are removed when the session is stopped or expires.
- Programs cannot access the internet or other LAN devices. Network-dependent installers, activation, updates, and multiplayer may fail.
- Only Windows `.exe` uploads up to 50 MB are accepted. The server must have enough disk, memory, and CPU for the app.

## Development

```sh
npm install
npm test
APP_PASSWORD='a-long-development-password' npm start
```
