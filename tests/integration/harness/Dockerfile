# Integration harness (spec 7): real sshd and tmux, plus the MOCK `claude` and `lavish-axi` stand-ins.
# Build context is tests/, so the stub and screen fixtures can be copied in.
FROM debian:stable-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-server tmux python3 procps \
 && rm -rf /var/lib/apt/lists/*

# dev: key auth only (the harness adds a per-run key at start). pw: a password and no key.
RUN useradd -m -s /bin/bash dev && usermod -p '*' dev \
 && useradd -m -s /bin/bash pw && echo 'pw:switchboard-pw' | chpasswd \
 && mkdir -p /run/sshd /home/dev/.ssh /home/dev/.fake \
 && chmod 700 /home/dev/.ssh && chown -R dev:dev /home/dev

ENV STUB_STATE=/home/dev/.fake STUB_SCREENS=/opt/switchboard/screens
RUN printf '%s\n' \
    'PasswordAuthentication yes' \
    'KbdInteractiveAuthentication no' \
    'PermitRootLogin no' \
    'MaxSessions 10' \
    'SetEnv STUB_STATE=/home/dev/.fake STUB_SCREENS=/opt/switchboard/screens' \
    > /etc/ssh/sshd_config.d/harness.conf

# Copied last so editing a stub or fixture doesn't rebuild the apt layer.
COPY fixtures/screens/ /opt/switchboard/screens/
COPY stubs/claude /usr/local/bin/claude
COPY integration/harness/fake-lavish-axi.sh /usr/local/bin/lavish-axi
RUN chmod 755 /usr/local/bin/claude /usr/local/bin/lavish-axi

EXPOSE 22
CMD ["/usr/sbin/sshd", "-D", "-e"]
