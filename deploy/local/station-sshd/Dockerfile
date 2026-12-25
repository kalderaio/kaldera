# A station's SSH server as deploy/station prepares it, for the station remote-access end-to-end test. It listens on
# all of the container's addresses so the port can be published to the host's localhost, where the agent reaches it.
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssh-server curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN useradd -m -s /bin/bash -c "remote access to this station" kalstation && usermod -p '*' kalstation \
    && mkdir -p /etc/ssh/auth_principals /run/sshd /usr/local/lib/kaldera \
    && echo kalstation > /etc/ssh/auth_principals/kalstation \
    && rm -f /etc/ssh/ssh_host_*
COPY --from=station sshd-kaldera-station.conf /etc/ssh/sshd_config.d/kaldera.conf
RUN sed -i 's/^ListenAddress .*/ListenAddress 0.0.0.0/' /etc/ssh/sshd_config.d/kaldera.conf
COPY --from=remote-access fetch-revoked-keys.sh /usr/local/lib/kaldera/fetch-revoked-keys.sh
COPY --from=sshd entrypoint.sh /entrypoint.sh
EXPOSE 22
ENTRYPOINT ["/entrypoint.sh"]
