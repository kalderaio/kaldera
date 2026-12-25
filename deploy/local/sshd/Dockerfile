# A server whose sshd is set up like an office node, for the remote-access end-to-end test.
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssh-server sudo curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN useradd -m -s /bin/bash kaladmin && usermod -p '*' kaladmin \
    && echo 'kaladmin ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/kaladmin && chmod 0440 /etc/sudoers.d/kaladmin \
    && mkdir -p /etc/ssh/auth_principals /run/sshd /usr/local/lib/kaldera \
    && echo kaladmin > /etc/ssh/auth_principals/kaladmin \
    && rm -f /etc/ssh/ssh_host_*
COPY --from=remote-access sshd-kaldera.conf /etc/ssh/sshd_config.d/kaldera.conf
COPY --from=remote-access fetch-revoked-keys.sh /usr/local/lib/kaldera/fetch-revoked-keys.sh
COPY --from=remote-access renew-host-cert.sh /usr/local/lib/kaldera/renew-host-cert.sh
COPY entrypoint.sh /entrypoint.sh
EXPOSE 22
ENTRYPOINT ["/entrypoint.sh"]
