FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
RUN dpkg --add-architecture i386 \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
      ca-certificates \
      fluxbox \
      libvkd3d1 \
      libvkd3d-shader1 \
      mesa-vulkan-drivers \
      novnc \
      websockify \
      wine \
      wine32:i386 \
      wine64 \
      x11vnc \
      xvfb \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home --shell /usr/sbin/nologin runner \
    && mkdir -p /home/runner/.wine /uploads \
    && chown -R runner:runner /home/runner

COPY entrypoint.sh /usr/local/bin/runner-entrypoint
COPY novnc-package.json /usr/share/novnc/package.json
RUN chmod 0555 /usr/local/bin/runner-entrypoint

USER 10001:10001
ENV HOME=/home/runner \
    DISPLAY=:0 \
    WINEDEBUG=-all
EXPOSE 6080
ENTRYPOINT ["/usr/local/bin/runner-entrypoint"]
