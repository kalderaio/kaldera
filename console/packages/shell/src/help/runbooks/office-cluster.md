# Office cluster: build and bootstrap

For the people installing the observatory office's three-server cluster. Each step names the file it uses and how to
check that it worked before moving on.

## 0. Before the servers

- [ ] Address plan on the office LAN: three node addresses, the API address (kube-vip), the MetalLB pool (10
  addresses outside DHCP), the gateway hosts. Replace the example addresses in `deploy/cluster/*`,
  `deploy/k8s/overlays/office` (gateway addresses, LAN ranges) and `deploy/systemd`.
- [ ] Each server: a mirrored OS disk and at least three dedicated data disks for Ceph. Put the servers on different
  power circuits and switches, so one failure takes out one server.
- [ ] A time source on the LAN (GNSS NTP server). Every timestamp the platform makes (arrival, latency, QC) depends on
  it.
- [ ] Harbor and Forgejo reachable from the LAN; `deploy/mirror/images.lock.yaml` pinned and mirrored
  (`deploy/mirror/mirror.sh`).

## 1. Kubernetes

1. On every server: `deploy/cluster/prepare-node.sh` (time, kernel settings, containerd through Harbor, audit policy).
   Check: `chronyc tracking` shows the office time server with an offset under 1 ms.
2. Put `deploy/cluster/kube-vip.yaml` in `/etc/kubernetes/manifests/` on node-1 (set the interface).
3. `kubeadm init --config deploy/cluster/kubeadm-config.yaml --upload-certs` on node-1, then the printed
   `kubeadm join ... --control-plane` on node-2 and node-3, each with kube-vip.yaml in place.
4. `kubectl taint nodes --all node-role.kubernetes.io/control-plane-`, install the CNI from Harbor.
   Check: three nodes Ready; stopping kube-vip's node moves the API address (the API still answers).

## 2. GitOps

1. Install ArgoCD from the Harbor chart, then `kubectl apply -f deploy/gitops/apps/project.yaml -f deploy/gitops/root.yaml`.
2. Waves -3 and -2 install the operators. Check: every Application Healthy, the operators' CRDs present.
3. Initialise OpenBao (`bao operator init`, keep the unseal shares with three different people), unseal on every
   replica, enable KV v2 at `kaldera/` and Kubernetes auth with role `external-secrets`.
4. Create the root CA `kaldera-internal-ca` (a ClusterIssuer of type CA; the CA key is generated offline and kept
   in OpenBao), and put its certificate at `kaldera/pki/region-ca` (`ca.crt`).
5. Fill the OpenBao keys listed in `deploy/secrets/external-secrets.yaml`:
   the IAM signing key, health and rsam tokens (issued by IAM after step 4 below), one PostgreSQL password per role,
   the ClickHouse password. Generate them; never reuse the development values (the services refuse them).
6. Wave -1 builds Ceph and the object store. Check: `ceph status` HEALTH_OK with 3 mons and every OSD up; the
   `ceph-block` StorageClass binds a test PVC; the archive, registry and pg-backup object users exist. Restrict each
   user to its bucket with a bucket policy.
7. Wave 0 starts PostgreSQL, ClickHouse and Kafka. Check: `kubectl cnpg status kaldera-pg` shows 3 instances with one
   synchronous standby and WAL archiving OK; a first backup completes; Kafka has 3 brokers and its topics.
8. Wave 1 starts the platform. The migration Jobs (iam, device, registry) run first. Check: every pod Ready, then the
   console's Service health page shows every service running.

## 3. Devices

1. Issue the gateway certificates (`deploy/k8s/overlays/office/gateway-certs.yaml`) and install them on the gateway
   hosts with `scripts/pki/export-device-cert.sh`.
2. Install the gateways (`deploy/systemd`); their files name only the gateway, the Scream! address and local paths.
   Put each gateway's mapping, built by `screamcap map` from the survey capture and the inventory, to the registry
   (`PUT /v1/gateways/{id}/sources/scream`), and set the links it probes; both reach the gateway without a restart
   and are edited later on the Gateways page.
3. Check: the console's Gateways page shows both gateways connected to Scream!, the coverage matrix full on both,
   and the health page healthy.
4. Sign in as a platform owner and open Platform settings, First installation, for the observatory, the volcano and its
   stations; the page also adds a gateway and maps its streams, instead of step 2's `PUT`. Check: all five steps done.

## Recovery notes

- **A server is lost.** Kubernetes, etcd, Ceph, PostgreSQL and Kafka all keep a majority on two servers. Replace the
  server, run `prepare-node.sh`, join it, and let Ceph rebalance before doing anything else to the cluster.
- **PostgreSQL** restores to a point in time from the object store (`kubectl cnpg` recovery from the backup);
  ClickHouse tables can be rebuilt (index from the archive objects; QC and telemetry from Kafka within retention).
- **OpenBao sealed after a full power loss**: three unseal share holders are needed. External secrets keep working from
  the existing Kubernetes secrets until it is unsealed.
