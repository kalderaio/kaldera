# Deployment

How the platform is installed on an observatory's office cluster. Everything is in `deploy/` and is
applied by ArgoCD from the observatory's own Git server; nothing is applied by hand after the bootstrap. The cluster
is air-gapped: images, charts and packages come from internal mirrors.

## What is where

| Path | Purpose |
|---|---|
| `deploy/cluster/` | kubeadm configuration and node preparation for the three office servers; MetalLB pool |
| `deploy/operators/` | Install order and pinning rules for the operators (below) |
| `deploy/gitops/` | ArgoCD project and applications, in sync waves |
| `deploy/rook-ceph/` | Ceph cluster, pools and object store |
| `deploy/data/` | PostgreSQL (CloudNativePG) and ClickHouse clusters, roles and databases |
| `deploy/strimzi/` | Kafka cluster, node pools, topics and users |
| `deploy/secrets/` | ExternalSecrets that read every secret from OpenBao; no secret values are in git |
| `deploy/openbao/` | `ssh-setup.sh`: OpenBao's SSH certificate authorities, roles and the access service's AppRole |
| `deploy/remote-access/` | Headscale, the private network between sites, with its access policy (`acl.hujson`) |
| `deploy/k8s/base/` | Every platform service (one directory each), the namespace and the network policies |
| `deploy/k8s/overlays/office/` | The office: site data as ConfigMaps (`config/`), Ingress hosts, gateway addresses, LAN policies, the release it runs |
| `deploy/k8s/overlays/national/` | The national region ([federation.md](../architecture/federation.md)) |
| `deploy/k8s/components/` | Kustomize components an overlay may turn on: `crisis` raises the minimum replicas ahead of a surge, `backup` copies the data to a second store ([Backups](backups.md)) |
| `deploy/k8s/notebooks/` | The `kaldera-notebooks` namespace for people's notebook servers: RBAC, network policies, limits |
| `deploy/notebooks/` | JupyterHub's configuration, the notebook image (lab settings, starters) and the local platform proxy |
| `deploy/images/` | Dockerfiles: `go.Dockerfile` builds any Go service, plus the Python apps and the console with its nginx |
| `deploy/releases/` | Platform releases ([Releases](releases.md)): one manifest per version with every image's digest, the component that pins a site to it, `release.py` and the signing public key |
| `deploy/mirror/` | `images.lock.yaml`: every image, chart and release manifest, pinned; `mirror.sh` copies them into Harbor, `bundle.sh` carries them across the air gap |
| `deploy/systemd/` | Units for the Scream! gateways, the station agent and the [outside watchdog](watchdog.md), which run on machines, not in Kubernetes |
| `deploy/station/` | `prepare-station.sh`: a station's SSH server for remote access through the agent |
| `deploy/openstack/` | The OpenStack profile ([below](#openstack)): OpenTofu, kubeadm for VMs, the site's values, StorageClasses, overlays |
| `deploy/capi/` | Cluster API on OpenStack, for when the platform manages several clusters |
| `deploy/local/` | The local development stack (see [running.md](../getting-started/running.md)) |

`make check` renders every overlay; run it before committing a change here.

## Install the office cluster

The runbook "Office cluster: build and bootstrap" in the console's Help centre walks through it step by step. This is
the bare-metal profile; on OpenStack, steps 1 to 3 are replaced by [OpenStack](#openstack). In short:

1. Prepare the three servers and build Kubernetes with kubeadm from `deploy/cluster`. Then install the pod network:
   Cilium, from the Harbor chart, in VXLAN mode (Calico is the alternative; mirror its images instead). Cilium reads
   the LAN interface's MTU and subtracts its 50 bytes of VXLAN itself, so leave its `MTU` unset unless the servers'
   interface MTU is wrong; with Calico set `calicoNetwork.mtu` to the LAN MTU less 50 (VXLAN) or 20 (IP-in-IP).
   Jumbo frames on the LAN (9000) give pods 8950.
2. Fill Harbor from `deploy/mirror/images.lock.yaml` (`mirror.sh` refuses anything unpinned). Images land at
   `harbor.local/mirror-<registry>/<path>`, the layout every manifest, kubeadm configuration and node's containerd
   (`hosts.toml`) uses; `deploy/mirror/check_refs.sh`, part of `make check`, refuses any other.
3. Install ArgoCD by hand once, from the Harbor chart, then
   `kubectl apply -f deploy/gitops/apps/project.yaml -f deploy/gitops/root.yaml`.
4. ArgoCD applies the rest in waves (below). Between waves, initialise and unseal OpenBao and fill its KV paths:
   `deploy/secrets/external-secrets.yaml` lists every key.
5. Replace the placeholders: the LAN range in `lan-policies.yaml`, the gateway addresses in `gateways.yaml`, the hosts in
   `ingress.yaml`, and the addresses the office gives to SeedLink and the live video relay.
6. Import a platform release into Harbor and point the overlay at it ([Releases](releases.md)).
7. Install the gateways on the two machines next to the Scream! servers: the binary in
   `/usr/local/bin/kaldera-gateway`, configuration and token in `/etc/kaldera/`, then
   `systemctl enable --now kaldera-gateway@a`.

### Bootstrap checklist

Things the waves cannot do for themselves. Tick them off in this order:

- [ ] **OpenStack only: the first `kube-system/cloud-config` Secret**, by hand, before ArgoCD (step 5 under
  [OpenStack](#openstack)). The nodes stay tainted and Cinder cannot make volumes until it exists.
- [ ] **ClickHouse cold bucket** (before wave 0). Create the bucket for ClickHouse's `cold` volume the same way as the
  other buckets (an object user on Ceph, or the cloud's S3 on OpenStack).
- [ ] **OpenBao `clickhouse/cold-s3`** (before wave 0): `endpoint` (the full URL with bucket and prefix), `access-key`,
  `secret-key`. ClickHouse does not start without it ([ClickHouse](storage-and-scaling.md#clickhouse)).
- [ ] **IAM's token signing keys** (before wave 1). Generate the pair with `iam keys generate private.pem
  public-keys.json` on an administrator's machine, store `private.pem` at `iam/signing-private-key` (property
  `private.pem`) and `public-keys.json` at `iam/signing-public-keys` (property `public-keys.json`), then delete the
  local `private.pem` ([Token signing keys](secrets.md#token-signing-keys)).
- [ ] **Service tokens and their grants** (after IAM is up). Issue each service's IAM token in Identity & access,
  store it at the OpenBao path its service doc names, and grant its roles in the same app. For example, the twin
  (`platform/twin-service-token`) needs viewer and precise-location reader of the platform and viewer of its
  catalogue ([twin.md](../analysis/twin.md)).
- [ ] **The first volcano** (once the console opens). A new installation holds no volcano, network or station. Sign in
  as a platform owner and follow [First installation](#first-installation).

### First installation

The console's home page invites a platform owner to set up an installation that has no volcano. The page stays in
Platform settings, First installation. Its five steps are:

1. **Observatory**: its name, language and time zone.
2. **Volcano**: its name and summit, placed on a map or typed. This writes both the registry's volcano and the events
   service's settings for it.
3. **Stations**: codes, position and channels. This writes the network and station to the registry, and the channels
   to the stream inventory together with the stream RSAM writes. Import a StationXML or SeisComP file on the Stations
   app's Stream inventory page instead when you have full instrument responses.
4. **Where the data comes from**: the SeedLink or Scream! server, and the [gateway](../edge/gateway.md) that reads it.
   The page gives the gateway's file and makes its token, then follows the connection from the data server to the
   platform and says which hop fails and what to check.
5. **Data on screen**: the waveform, then RSAM and the earthquake detector. The detector compares stations, so leave it
   off until three stations send data.

Nothing about the setup itself is stored: each step is done when what it makes exists, so it can be left, continued
on another computer, or partly done by import. If a step fails half-way, correct it and save again.

On the office cluster a gateway whose id starts with `gw-` signs in with its device certificate only
(`AUTH_CERT_ONLY_DEVICES`), through the services' certificate listeners; any other id uses a token.

### Sync waves

| Wave | Applications | Path |
|---|---|---|
| -3 | metallb, cert-manager, external-secrets, openbao | Helm charts from Harbor |
| -2 | rook-ceph-operator, strimzi-operator, cloudnative-pg, clickhouse-operator, ingress-nginx, metrics-server, keda | Helm charts from Harbor |
| -1 | cluster-config (MetalLB pool), rook-ceph, secrets | `deploy/cluster/argocd`, `deploy/rook-ceph`, `deploy/secrets` |
| 0 | data (PostgreSQL, ClickHouse), streaming (Kafka), loki, alloy | `deploy/data`, `deploy/strimzi/overlays/office`; Loki and Alloy are Helm charts from Harbor |
| 1 | platform (every service, its PKI, policies) | `deploy/k8s/overlays/office` |
| 1 | remote-access (Headscale) | `deploy/remote-access/headscale` |
| 1 | notebooks (JupyterHub) | `deploy/k8s/notebooks` |

Only `platform` prunes: removing a storage or data resource from git must never delete data. Each service's
migration Job runs before the service starts ([Schema migrations](releases.md#schema-migrations)).

Inside `platform` the order continues, and each wave waits until the one before is healthy:

| Wave | What |
|---|---|
| PreSync | every migration Job |
| -2 | OpenFGA |
| -1 | the authorization model (the `openfga-bootstrap` Job) and IAM |
| 0 | the data path: ingest, projector, wavearchive, SeedLink, FDSNWS, the data API, and the registry they read the stream inventory from; with them the ConfigMaps, Services and policies |
| 1 | every application, the console included |

The waves are set in `deploy/k8s/base/kustomization.yaml` by label: a new service lands in wave 1 unless it is added
to an earlier list.

## Operators

Each manages the custom resources in this repository. ArgoCD installs them in [waves](#sync-waves).

| # | Operator | Namespace | Manages |
|---|---|---|---|
| 1 | cert-manager | `cert-manager` | Certificates for ingress and service TLS |
| 2 | Rook-Ceph | `rook-ceph` | Object storage (S3 API), block storage |
| 3 | Strimzi | `strimzi-system` | Kafka, topics, users |
| 4 | CloudNativePG | `cnpg-system` | PostgreSQL clusters and backups |
| 5 | ClickHouse Operator | `clickhouse` | ClickHouse clusters |
| 6 | OpenBao | `openbao` | Secrets |
| 7 | ArgoCD | `argocd` | GitOps delivery of everything above; installed by hand first |

Flink, NATS and Argo Workflows are planned and not installed yet.

**Pinning.** Every operator and component is pinned to an exact version in the internal mirror. Versions read
`PINNED` until they have been tested together in the pilot; ArgoCD refuses to sync them before then, which is
intended. Operators are upgraded one at a time, in the order above.

**After each install:** the operator's pod is `Running` and its CRDs are present (`kubectl get crd`), a test custom
resource reconciles and is removed cleanly, and its metrics show in Prometheus.

## Kafka

Managed by Strimzi in `kaldera-streaming`: KRaft with three controllers and three brokers, a TLS listener,
replication 3 and minimum in-sync replicas 2, so an acknowledged write survives the loss of one node. Topic
auto-creation is off: every topic is defined in `deploy/strimzi/base/topics.yaml` and described
in `contracts/events/README.md`. Each service that uses Kafka has its own least-privilege user in
`deploy/strimzi/base/users.yaml`.

KEDA has one too: `keda`, with Describe on the groups `projector`, `projector-segments` and `wavearchive` and on
their topics, and nothing else, so it reads committed and end offsets but can neither read a message nor join or reset
a group. Its certificate reaches `kaldera-platform` like the services' (ExternalSecret `kafka-user-keda`), where the
TriggerAuthentication `kafka-keda` reads it; no pod mounts it. KEDA's operator connects from the `keda` namespace,
which has no NetworkPolicy, and the internal listener (9093) admits every namespace, so no policy changes for it.

Before production: pin the Kafka version to one the Strimzi release supports, confirm the Strimzi API version
against the installed CRDs, and size brokers and storage from the capacity plan (the values here are for the pilot).

## Site data

The office overlay's `config/` files become ConfigMaps, with a content hash in their names so a change rolls the pods
that use them. They are site data, not code. An installation can start with them as they are, empty, and be filled in the console.

| File | ConfigMap | Used by | How to produce it |
|---|---|---|---|
| `inventory.json` | `stream-inventory` | registry, on its first start only | The stream inventory's seed. Afterwards the registry's copy is authoritative: import a SeisComP inventory or StationXML on the Stations app's Stream inventory page (or `inventory import -format seiscomp -in <file> -apply`), and keep a snapshot with `inventory export`. Ingest, fdsnws, dataapi, QC and health follow the registry's inventory within 30 s; ingest refuses waveform uploads while it is empty. |
| `network.json` | `registry-seed` | registry, on its first start only | The observatory's places (Sites with roles, [platform-model.md](../architecture/platform-model.md)). The file here holds only an organization and one unit: volcanoes, networks and stations are added in the console ([First installation](#first-installation)). Change it to start from a prepared network. |
| `health.json` | `health-config` | health, on its first start only | The health rules' seed (layer owners, staleness, Kafka lag limits, derived-product freshness). Afterwards the rules are settings in health's database, changed in the console without a restart. |

Telemetry stations have no file. Ingest, dataapi and device read them from the registry (`STATIONS_REGISTRY_URL`) every
30 s, with the `platform/stations-registry-token` from OpenBao (an IAM service token that may read every network): every
station place that is not retired, with the telemetry channels (`telemetry_channel_id` and unit) of the sensor channels
of its installed instruments. A station or channel added in the console is accepted within 30 s. If the registry
is unreachable the last list stays; a service that has not yet read it knows no stations and refuses their data.

Gateways have no mapping file either. Each gateway's file (`deploy/systemd/gateway-a.example.json`) holds only what
is local to it: its id, its sources (each Scream! or SeedLink server's address), its data directory, its status address and the
platform's ingest and device addresses. What it reads is in the registry, edited on the console's Gateways page
(Mapping tab): each source's stream mapping (Scream! system and stream ID, or SeedLink SEED codes, to SID), a SeedLink
source's stations, selectors and begin time, the canary stream and the links it
probes. The device service serves it to the gateway as its desired state (`GET /v1/gateways/{id}/desired-state`) and
the gateway applies a change within 10 s, without a restart; blocks it kept from streams that were unmapped are
delivered then. The first mapping comes from `screamcap map` (or `inventory scream-map`), whose output is the body of
the registry's `PUT /v1/gateways/{id}/sources/{source}`; the gateway itself is added on the First installation page, in the registry seed or with
`POST /v1/gateways`.

Station coordinates are classified (`restricted`). These ConfigMaps are readable by anyone with read access to the
namespace; keep that access to platform operators.

The master data people enter in the apps (volcanoes and their tuning, access, on-call teams, warning contacts,
lahar and gas setup) moves between sites as a reviewed bundle: see [Site data bundles](site-data.md).

## Live video

The live video relay ([cameras](../measurements/cameras.md)) needs, besides its OpenBao keys, an address on the office network that viewers'
browsers can reach on port 8189 (UDP and TCP). Set it in the office overlay, in both the `live-relay-media`
Service and `MTX_WEBRTCADDITIONALHOSTS`. Cameras are pulled over TCP.

On bare metal it comes from MetalLB's `office-lan-fixed` pool (`deploy/cluster/argocd/metallb.yaml`). That pool
holds every address something outside the cluster is configured with, and hands out nothing by itself, so no
Service can take one first (placeholders):

| Address | Service | Configured outside the cluster in |
|---|---|---|
| 10.20.0.60 | ingress-nginx (console and APIs) | LAN DNS for the console and API hosts |
| 10.20.0.61 | SeedLink | SeisComP and other SeedLink clients |
| 10.20.0.62 | ingest mTLS | the gateways' ingest address |
| 10.20.0.63 | device mTLS | the gateways' device address |
| 10.20.0.64 | spare | |
| 10.20.0.65 | Kafka federation bootstrap | the national region's route and firewall rule |
| 10.20.0.66 | Headscale | the router's forward |
| 10.20.0.67 | live video relay media | `MTX_WEBRTCADDITIONALHOSTS` (viewers' browsers) |

The `office-lan` pool (10.20.0.70 to 10.20.0.89) is handed out in turn, only to Strimzi's per-broker federation
addresses, which clients learn from the bootstrap. Twenty addresses leave room to add brokers. Each Service has its
own address; change an address in the overlay and in whatever names it outside, together.

## OpenStack

The same platform on an OpenStack cloud: VMs instead of servers, Octavia instead of kube-vip and MetalLB,
Cinder and the cloud's S3 instead of Rook-Ceph. Everything else (operators, sync waves, OpenBao, the platform) is the
bare-metal install.

Both profiles use one set of manifests. `deploy/gitops/root-openstack.yaml` points at `deploy/gitops/openstack`,
which takes every application in `deploy/gitops/apps`, drops MetalLB, its pool and Rook-Ceph, and adds the cloud
controller manager, Cinder CSI and the StorageClasses. The applications that carry storage, addresses or
object-store keys (data, streaming, platform, remote-access, secrets) point at overlays under `deploy/openstack/`, so
an application added to `deploy/gitops/apps` reaches both profiles. The site's values live in one kustomize
component, `deploy/openstack/profile`: a ConfigMap that is never applied, copied into the manifests by replacements.
The StorageClasses are `cinder-ssd` (databases, Kafka, Headscale) and `cinder-standard` (the default); both retain
volumes on claim deletion, allow expansion and bind on first consumer, so a volume is made in its node's zone.
`make check` renders the OpenStack overlays too.

### What the data centre provides

| What | Used for |
|---|---|
| A project with quota for 3 control-plane VMs, N workers, their volumes and about 8 load balancers | the cluster |
| Nova, with at least three hypervisors (anti-affinity) and ideally three availability zones | the VMs |
| A Glance image with containerd, kubeadm, kubelet and kubectl of the chosen Kubernetes version (image-builder) | every node |
| A Neutron network: a provider network the data centre routes, or a tenant network with a router | nodes and VIPs |
| Its MTU, and addresses outside the allocation pool for the API VIP and the published Services | kubeadm, the CNI, `profile/values.yaml` |
| Octavia with the ovn provider (UDP listeners, and TCP and UDP-CONNECT health monitors, which need a recent ovn-octavia-provider); amphora if ovn is not offered | every LoadBalancer Service |
| Cinder with two volume types, fast (SSD or NVMe) and standard | the StorageClasses |
| An S3 endpoint (Ceph RGW or Swift s3api) and EC2 credentials, one per consumer, with its buckets created | archive, segments, registry, releases, Loki, PostgreSQL backups |
| An application credential for the project (roles to manage load balancers, volumes and ports) and the API's CA | OpenTofu, the cloud controller manager, Cinder CSI, CAPO |
| Reachability from the VMs to Harbor, Forgejo, NTP and DNS | the air-gapped install |

### Steps

1. **Bundle (connected side).** Pin the lock, then `deploy/mirror/bundle.sh export <dir>`: every image as an OCI
   archive, every chart, the Cluster API release manifests, the OpenTofu OpenStack provider, the lock and
   `SHA256SUMS`. `bundle.sh list` shows what is in the lock and what is still unpinned; `--dry-run` prints the
   commands. Carry the directory in.
2. **Import (inside).** `deploy/mirror/bundle.sh import <dir> harbor.local` checks every checksum, refuses unpinned
   entries, and pushes images to `harbor.local/mirror-<registry>/<path>`, charts to `oci://harbor.local/charts` and
   manifests to `harbor.local/manifests/<name>:<version>` (skopeo, helm, oras; log in to Harbor first). Point
   OpenTofu at the provider with a `filesystem_mirror` in `~/.tofurc` for `<dir>/tofu-providers`.
3. **VMs (OpenTofu).** In `deploy/openstack/tofu`: copy `terraform.tfvars.example` to `terraform.tfvars` (it is
   ignored by git) and fill in the site's values; credentials come from the `clouds.yaml` entry named by `cloud`,
   never from a file in the repository. `tofu init && tofu apply`. It makes the network (or uses
   `existing_network_id`), security groups that open only SSH and the API to `admin_cidrs`, etcd between control
   planes, kubelet, NodePorts from the cluster subnet and the CNI's ports (`cni`: Cilium by default, or Calico), an
   anti-affinity server group for the control plane, the VMs (boot from volume, spread over the zones), and the API
   load balancer (`octavia_provider`: ovn by default, or amphora). cloud-init
   trusts the internal CA, sends every image pull through Harbor (containerd `hosts.toml` with the CA) and sets NTP.
   Keep the state in a backend inside the data centre; it holds no secrets.
4. **Kubernetes (kubeadm).** On the first control-plane VM,
   `kubeadm init --config deploy/openstack/cluster/kubeadm-config.yaml --upload-certs` with the endpoint and node
   address from `tofu output`, then join the other two control planes and the workers. There is no kube-vip: the
   API's address is the Octavia VIP. Install Cilium from the Harbor chart in VXLAN mode. Neutron networks are often
   1450 (VXLAN or Geneve underneath) rather than 1500, and Cilium takes the MTU from the VM's interface, which is
   right only if Neutron's DHCP set it. Set Cilium's `MTU` to `tofu output network_mtu`, the Neutron MTU, to be
   sure; Cilium subtracts its own 50 bytes. With Calico (`cni = "calico"`)
   set `calicoNetwork.mtu` to `tofu output pod_mtu`, the Neutron MTU less `cni_overhead`. Nodes stay tainted
   `node.cloudprovider.kubernetes.io/uninitialized` until the next step.
5. **Cloud provider (bootstrap, once).** Create `kube-system/cloud-config` by hand with `cloud.conf` and `ca.crt` in
   the form `deploy/openstack/secrets/cloud-config.yaml` writes, from the application credential (read it from a
   file outside git, `kubectl create secret generic --from-file`). Render the cloud controller manager and Cinder
   CSI charts from Harbor with the values in `deploy/gitops/openstack` and apply them, and apply
   `deploy/openstack/storage`. ArgoCD takes them over later.
6. **Site values.** Set `deploy/openstack/profile/values.yaml` (fast StorageClass, S3 endpoint for PostgreSQL
   backups and the addresses behind it for the services' egress policy, the VIPs, and with amphorae
   `nodeCIDR` = `tofu output node_cidr`), the volume types in
   `deploy/openstack/storage/storageclasses.yaml`, and `cluster.name`/`clusterID` in the two OpenStack applications
   if the project holds more than one cluster. The office overlay's own placeholders (step 5 of the bare-metal
   install) still apply.
7. **GitOps.** Install ArgoCD from the Harbor chart, then
   `kubectl apply -f deploy/gitops/apps/project.yaml -f deploy/gitops/root-openstack.yaml`. Waves as on bare metal,
   with `openstack-cloud-controller-manager`, `cinder-csi` and `storage-classes` in wave -3 instead of MetalLB, and
   no Rook-Ceph or MetalLB pool.
8. **OpenBao.** Besides the bare-metal keys, fill `openstack/cloud` (`auth-url`, `region`,
   `application-credential-id`, `application-credential-secret`, `ca.crt`, `lb-subnet-id` from
   `tofu output lb_subnet_id`, and `lb-provider=amphora` only with amphorae: absent means ovn) and `objectstore/<consumer>` for archive, registry, segments, releases and loki
   (`endpoint` as host:port, `access-key`, `secret-key`) and pg-backup (keys only). If the cloud's S3 certificate is
   not from the internal CA, add its CA to `pki/region-ca` (the bundle every client trusts). The ExternalSecret
   `cloud-config` then keeps the bootstrap Secret current.

### Load balancers on Octavia

Every LoadBalancer Service gets an internal Octavia load balancer on its fixed VIP (`loadBalancerIP` from
`profile/values.yaml`) and a health monitor, so only nodes with a ready pod receive traffic.

**ovn (the default).** OVN load-balances in the virtual network itself, with no VMs, and keeps the client's address:
with `externalTrafficPolicy: Local` (every published Service, and ingress-nginx in the OpenStack profile) pods see the
real client. That is what the LAN NetworkPolicies (SeedLink from the LAN, the mTLS listeners from the gateways) and
Headscale's STUN need, so they work as on bare metal. Its limits:

- L4 only: no L7 policies, no TLS termination, no PROXY protocol, no idle timeouts (the timeout annotations are
  skipped), and `SOURCE_IP_PORT` is its only balancing method (`lb-method` in `cloud.conf`, and in OpenTofu's API
  load balancer).
- Health monitors (TCP, UDP-CONNECT) depend on the ovn-octavia-provider version; on an old one, creating a load
  balancer with a monitor fails. Check before the pilot, and set `create-monitor=false` in `cloud.conf` if it has
  none.
- No allowed CIDRs. The client's address reaches the nodes, so the cloud controller manager
  (`manage-security-groups=true`, set for ovn) opens each Service's NodePorts on the nodes' ports to its
  `loadBalancerSourceRanges` only; NetworkPolicies check again in the cluster.

**amphora (opt-in).** Include the component `deploy/openstack/amphora` in `deploy/openstack/platform` and
`deploy/gitops/openstack`, and set `lb-provider=amphora` in OpenBao. Amphorae proxy every connection, so pods see the
amphora's address on the cluster subnet. The component turns on the PROXY protocol between Octavia and ingress-nginx,
and admits `nodeCIDR` in the SeedLink and mTLS NetworkPolicies; `loadBalancerSourceRanges` then filter as the
listeners' allowed CIDRs. Through amphorae Headscale's STUN sees the amphora, so clients relay over DERP (443).
Every load balancer is two small VMs; count them in the quota.

| Service | Ports | Notes |
|---|---|---|
| ingress-nginx | 80, 443/TCP | client address from `externalTrafficPolicy: Local` (ovn) or the PROXY protocol (amphora); 30-minute idle timeout for exports and agent downloads with amphorae |
| `seedlink` | 18000/TCP | the LAN policy admits the LAN, and with amphorae also `nodeCIDR`; one-hour idle timeout with amphorae |
| `ingest-mtls`, `device-mtls` | 443/TCP | TLS passes through; only the gateways' addresses get through (security groups with ovn, allowed CIDRs with amphorae) |
| `live-relay-media` | 8189/UDP and 8189/TCP | Octavia UDP listener; VIP and `MTX_WEBRTCADDITIONALHOSTS` both from `liveRelayIP` |
| `headscale` | 443/TCP, 3478/UDP | STUN sees the client with ovn; one-hour idle timeout with amphorae |
| Kafka federation | 9094/TCP | bootstrap VIP from `kafkaFederationIP`; Strimzi adds one load balancer per broker |

A Service with both TCP and UDP (the relay, Headscale) needs a cloud controller manager release that supports mixed
protocols; on an older one, split each into a TCP and a UDP Service.

## Several clusters (Cluster API)

The office cluster does not need a management cluster. When the platform manages several clusters, Cluster API
with the OpenStack provider (CAPO) creates them from `deploy/capi`:

1. Import the bundle (above); it carries the Cluster API, CAPO and ORC images and release manifests. Copy each
   provider's components file and `metadata.yaml` from Harbor's `manifests/` to
   `/var/lib/kaldera/capi/<provider>/<version>/` on the host that runs clusterctl, and set the versions in
   `deploy/capi/clusterctl.yaml`.
2. On the management cluster (the office cluster, or a small one made with OpenTofu): install ORC from its manifest,
   then `clusterctl init --config deploy/capi/clusterctl.yaml --core cluster-api --bootstrap kubeadm --control-plane
   kubeadm --infrastructure openstack`. Controller images come from Harbor.
3. Per cluster: create its server groups (`openstack server group create --policy anti-affinity` for the control
   plane, `soft-anti-affinity` for workers), put its application credential in OpenBao at `openstack/capi-<name>`
   (`clouds.yaml`, `cacert`), set the variables listed at the top of `cluster-template.yaml` (`WORKER_MIN` and
   `WORKER_MAX` bound the cluster-autoscaler) and run
   `clusterctl generate cluster <name> --target-namespace <name> --from deploy/capi/cluster-template.yaml | kubectl apply -f -`.
4. When its API answers, bootstrap it like [OpenStack](#openstack), from step 4 on but without `kubeadm init` and the
   joins, which Cluster API has already done (CNI, cloud-config, the cloud controller manager, Cinder,
   ArgoCD with `root-openstack.yaml`).

The cluster-autoscaler for each cluster runs in the management cluster, in the cluster's namespace, and reads the
workload cluster through the kubeconfig Cluster API keeps. It adds workers while pods are pending and removes idle
ones after 10 minutes, never outside the MachineDeployment's min and max.
