<!-- Translated from ../../operations/deployment.md version 1a41571fccbc -->

# Pemasangan

Cara platform dipasang di kluster kantor sebuah observatorium. Semuanya ada di `deploy/` dan diterapkan oleh ArgoCD
dari server Git milik observatorium itu sendiri; setelah bootstrap, tidak ada yang diterapkan secara manual. Kluster
ini terisolasi dari jaringan luar (air-gapped): image, chart, dan paket berasal dari mirror internal.

## Letak setiap bagian

| Path | Kegunaan |
|---|---|
| `deploy/cluster/` | Konfigurasi kubeadm dan penyiapan node untuk ketiga server kantor; pool MetalLB |
| `deploy/operators/` | Urutan pemasangan dan aturan penetapan versi untuk operator (di bawah) |
| `deploy/gitops/` | Proyek dan aplikasi ArgoCD, dalam gelombang sinkronisasi |
| `deploy/rook-ceph/` | Kluster Ceph, pool, dan penyimpanan objek |
| `deploy/data/` | Kluster PostgreSQL (CloudNativePG) dan ClickHouse, peran, dan basis data |
| `deploy/strimzi/` | Kluster Kafka, node pool, topik, dan pengguna |
| `deploy/secrets/` | ExternalSecret yang membaca setiap rahasia dari OpenBao; tidak ada nilai rahasia di git |
| `deploy/openbao/` | `ssh-setup.sh`: otoritas sertifikat SSH di OpenBao, peran, dan AppRole milik layanan akses |
| `deploy/remote-access/` | Headscale, jaringan privat antarlokasi, dengan kebijakan aksesnya (`acl.hujson`) |
| `deploy/k8s/base/` | Setiap layanan platform (masing-masing satu direktori), namespace, dan kebijakan jaringan |
| `deploy/k8s/overlays/office/` | Kantor: data lokasi sebagai ConfigMap (`config/`), host Ingress, alamat gateway, kebijakan LAN, rilis yang dijalankannya |
| `deploy/k8s/overlays/national/` | Wilayah nasional ([federation.md](../architecture/federation.md)) |
| `deploy/k8s/components/` | Komponen Kustomize yang dapat diaktifkan sebuah overlay: `crisis` menaikkan jumlah minimum replika sebelum terjadi lonjakan, `backup` menyalin data ke penyimpanan kedua ([Pencadangan](backups.md)) |
| `deploy/k8s/notebooks/` | Namespace `kaldera-notebooks` untuk server notebook milik pengguna: RBAC, kebijakan jaringan, batas |
| `deploy/notebooks/` | Konfigurasi JupyterHub, image notebook (pengaturan lab, contoh awal), dan proxy platform lokal |
| `deploy/images/` | Dockerfile: `go.Dockerfile` membangun layanan Go mana pun, ditambah aplikasi Python dan konsol dengan nginx-nya |
| `deploy/releases/` | Rilis platform ([Rilis](releases.md)): satu manifes per versi dengan digest setiap image, komponen yang menetapkan versi itu untuk sebuah lokasi, `release.py`, dan kunci publik penandatanganan |
| `deploy/mirror/` | `images.lock.yaml`: setiap image, chart, dan manifes rilis, dengan versi yang ditetapkan; `mirror.sh` menyalinnya ke Harbor, `bundle.sh` membawanya melintasi air gap |
| `deploy/systemd/` | Unit untuk gateway Scream!, agen stasiun, dan [watchdog di luar platform](watchdog.md), yang berjalan di mesin, bukan di Kubernetes |
| `deploy/station/` | `prepare-station.sh`: server SSH stasiun untuk akses jarak jauh melalui agen |
| `deploy/openstack/` | Profil OpenStack ([di bawah](#openstack)): OpenTofu, kubeadm untuk VM, nilai-nilai lokasi, StorageClass, overlay |
| `deploy/capi/` | Cluster API di OpenStack, untuk saat platform mengelola beberapa kluster |
| `deploy/local/` | Stack pengembangan lokal (lihat [running.md](../getting-started/running.md)) |

`make check` me-render setiap overlay; jalankan sebelum membuat commit untuk perubahan di sini.

## Memasang kluster kantor

Buku pedoman operasi "Office cluster: build and bootstrap" di Pusat bantuan konsol memandu pemasangan ini langkah demi
langkah. Ini adalah profil bare-metal; di OpenStack, langkah 1 sampai 3 digantikan oleh [OpenStack](#openstack).
Ringkasnya:

1. Siapkan ketiga server dan bangun Kubernetes dengan kubeadm dari `deploy/cluster`. Lalu pasang jaringan pod: Cilium,
   dari chart di Harbor, dalam mode VXLAN (Calico adalah alternatifnya; jika memakainya, mirror image Calico sebagai
   gantinya). Cilium membaca MTU antarmuka LAN dan mengurangkan sendiri 50 byte untuk VXLAN, jadi biarkan `MTU`-nya
   tidak diisi kecuali MTU antarmuka server salah; dengan Calico, isi `calicoNetwork.mtu` dengan MTU LAN dikurangi 50
   (VXLAN) atau 20 (IP-in-IP). Jumbo frame di LAN (9000) memberi pod 8950.
2. Isi Harbor dari `deploy/mirror/images.lock.yaml` (`mirror.sh` menolak apa pun yang versinya belum ditetapkan).
   Image ditempatkan di `harbor.local/mirror-<registry>/<path>`, tata letak yang dipakai setiap manifes, konfigurasi
   kubeadm, dan containerd (`hosts.toml`) di setiap node; `deploy/mirror/check_refs.sh`, bagian dari `make check`,
   menolak tata letak lain.
3. Pasang ArgoCD secara manual satu kali, dari chart di Harbor, lalu
   `kubectl apply -f deploy/gitops/apps/project.yaml -f deploy/gitops/root.yaml`.
4. ArgoCD menerapkan sisanya dalam gelombang (di bawah). Di antara gelombang, inisialisasi dan unseal OpenBao, lalu
   isi path KV-nya: `deploy/secrets/external-secrets.yaml` mencantumkan setiap kunci.
5. Ganti placeholder: rentang LAN di
   `lan-policies.yaml`, alamat gateway di `gateways.yaml`, host di `ingress.yaml`, serta alamat yang diberikan kantor
   untuk SeedLink dan relay video langsung.
6. Impor sebuah rilis platform ke Harbor dan arahkan overlay ke rilis itu ([Rilis](releases.md)).
7. Pasang gateway di kedua mesin di samping server Scream!: biner di `/usr/local/bin/kaldera-gateway`, konfigurasi dan
   token di `/etc/kaldera/`, lalu `systemctl enable --now kaldera-gateway@a`.

### Daftar periksa bootstrap

Hal-hal yang tidak dapat dilakukan sendiri oleh gelombang sinkronisasi. Centang satu per satu sesuai urutan ini:

- [ ] **Hanya OpenStack: Secret `kube-system/cloud-config` yang pertama**, secara manual, sebelum ArgoCD (langkah 5 di
  bagian [OpenStack](#openstack)). Selama Secret itu belum ada, node tetap memiliki taint dan Cinder tidak dapat
  membuat volume.
- [ ] **Bucket cold ClickHouse** (sebelum gelombang 0). Buat bucket untuk volume `cold` milik ClickHouse dengan cara
  yang sama seperti bucket lain (pengguna objek di Ceph, atau S3 milik cloud di OpenStack).
- [ ] **OpenBao `clickhouse/cold-s3`** (sebelum gelombang 0): `endpoint` (URL lengkap dengan bucket dan prefiks),
  `access-key`, `secret-key`. ClickHouse tidak dapat dimulai tanpanya
  ([ClickHouse](storage-and-scaling.md#clickhouse)).
- [ ] **Kunci penandatangan token IAM** (sebelum gelombang 1). Buat pasangan kunci dengan
  `iam keys generate private.pem public-keys.json` di komputer administrator, simpan `private.pem` di
  `iam/signing-private-key` (properti `private.pem`) dan `public-keys.json` di `iam/signing-public-keys` (properti
  `public-keys.json`), lalu hapus `private.pem` lokal ([Kunci penandatangan token](secrets.md#kunci-penandatangan-token)).
- [ ] **Token layanan dan pemberian aksesnya** (setelah IAM aktif). Terbitkan token IAM setiap layanan di aplikasi
  Identitas & akses, simpan di path OpenBao yang disebut dokumentasi layanan itu, dan berikan perannya di aplikasi yang sama. Misalnya,
  kembaran digital (`platform/twin-service-token`) memerlukan peran Pembaca dan Lokasi tepat pada platform serta
  Pembaca pada katalognya ([twin.md](../analysis/twin.md)).
- [ ] **Gunung api pertama** (setelah konsol terbuka). Pemasangan baru tidak berisi gunung api, jaringan, atau stasiun.
  Masuk sebagai pemilik platform dan ikuti [Pemasangan pertama](#pemasangan-pertama).

### Pemasangan pertama

Beranda konsol mengajak pemilik platform menyiapkan pemasangan yang belum memiliki gunung api. Halamannya tetap ada di
Pengaturan platform, Pemasangan pertama. Lima langkahnya:

1. **Observatorium**: nama, bahasa, dan zona waktunya.
2. **Gunung api**: nama dan puncaknya, ditempatkan di peta atau diketik. Langkah ini menulis gunung api di registri
   sekaligus pengaturannya di layanan events.
3. **Stasiun**: kode, posisi, dan kanal. Langkah ini menulis jaringan dan stasiun ke registri, serta kanalnya ke
   inventaris aliran beserta aliran yang ditulis RSAM. Jika Anda memiliki respons instrumen lengkap, impor berkas
   StationXML atau SeisComP di halaman Inventaris aliran pada aplikasi Stasiun.
4. **Asal data**: server SeedLink atau Scream!, dan [gateway](../edge/gateway.md) yang membacanya. Halaman ini memberi
   berkas gateway dan membuat tokennya, lalu mengikuti sambungan dari server data sampai platform dan menyebutkan
   bagian mana yang gagal serta apa yang perlu diperiksa.
5. **Data di layar**: gelombangnya, lalu RSAM dan detektor gempa. Detektor membandingkan stasiun, jadi biarkan mati
   sampai tiga stasiun mengirim data.

Penyiapan itu sendiri tidak disimpan: sebuah langkah selesai bila yang dibuatnya sudah ada, sehingga boleh
ditinggalkan, dilanjutkan di komputer lain, atau sebagian diisi lewat impor. Jika sebuah langkah gagal di tengah,
perbaiki lalu simpan lagi.

Di kluster kantor, gateway yang id-nya diawali `gw-` hanya dapat masuk dengan sertifikat perangkatnya
(`AUTH_CERT_ONLY_DEVICES`), lewat listener sertifikat layanan; id lain memakai token.

### Gelombang sinkronisasi

| Gelombang | Aplikasi | Path |
|---|---|---|
| -3 | metallb, cert-manager, external-secrets, openbao | Chart Helm dari Harbor |
| -2 | rook-ceph-operator, strimzi-operator, cloudnative-pg, clickhouse-operator, ingress-nginx, metrics-server, keda | Chart Helm dari Harbor |
| -1 | cluster-config (pool MetalLB), rook-ceph, secrets | `deploy/cluster/argocd`, `deploy/rook-ceph`, `deploy/secrets` |
| 0 | data (PostgreSQL, ClickHouse), streaming (Kafka), loki, alloy | `deploy/data`, `deploy/strimzi/overlays/office`; Loki dan Alloy adalah chart Helm dari Harbor |
| 1 | platform (setiap layanan, PKI-nya, kebijakan) | `deploy/k8s/overlays/office` |
| 1 | remote-access (Headscale) | `deploy/remote-access/headscale` |
| 1 | notebooks (JupyterHub) | `deploy/k8s/notebooks` |

Hanya `platform` yang melakukan prune: menghapus sumber daya penyimpanan atau data dari git tidak boleh sampai
menghapus data. Job migrasi setiap layanan berjalan sebelum layanan itu dimulai ([Migrasi
skema](releases.md#migrasi-skema)).

Di dalam `platform` urutannya berlanjut, dan setiap gelombang menunggu sampai gelombang sebelumnya sehat:

| Gelombang | Isi |
|---|---|
| PreSync | setiap Job migrasi |
| -2 | OpenFGA |
| -1 | model otorisasi (Job `openfga-bootstrap`) dan IAM |
| 0 | jalur data: ingest, projector, wavearchive, SeedLink, FDSNWS, API data, dan registri tempat semuanya membaca inventaris aliran; bersama itu ConfigMap, Service, dan kebijakan |
| 1 | setiap aplikasi, termasuk konsol |

Gelombang ditetapkan di `deploy/k8s/base/kustomization.yaml` berdasarkan label: layanan baru masuk ke gelombang 1
kecuali ditambahkan ke daftar yang lebih awal.

## Operator

Masing-masing mengelola custom resource di repositori ini. ArgoCD memasangnya dalam [gelombang](#gelombang-sinkronisasi).

| # | Operator | Namespace | Mengelola |
|---|---|---|---|
| 1 | cert-manager | `cert-manager` | Sertifikat untuk TLS ingress dan layanan |
| 2 | Rook-Ceph | `rook-ceph` | Penyimpanan objek (API S3), penyimpanan blok |
| 3 | Strimzi | `strimzi-system` | Kafka, topik, pengguna |
| 4 | CloudNativePG | `cnpg-system` | Kluster dan cadangan PostgreSQL |
| 5 | ClickHouse Operator | `clickhouse` | Kluster ClickHouse |
| 6 | OpenBao | `openbao` | Rahasia |
| 7 | ArgoCD | `argocd` | Pengiriman GitOps untuk semua yang di atas; dipasang secara manual paling awal |

Flink, NATS, dan Argo Workflows direncanakan dan belum dipasang.

**Penetapan versi.** Setiap operator dan komponen ditetapkan ke satu versi persis di mirror internal. Versi tertulis
`PINNED` sampai semuanya diuji bersama dalam percontohan; sebelum itu ArgoCD menolak menyinkronkannya, dan itu memang
disengaja. Operator dimutakhirkan satu per satu, dengan urutan di atas.

**Setelah setiap pemasangan:** pod operator berstatus `Running` dan CRD-nya ada (`kubectl get crd`), sebuah custom
resource uji berhasil direkonsiliasi dan dihapus dengan bersih, dan metriknya tampil di Prometheus.

## Kafka

Dikelola oleh Strimzi di `kaldera-streaming`: KRaft dengan tiga controller dan tiga broker, listener TLS, replikasi 3,
dan minimum replika sinkron (in-sync) 2, sehingga penulisan yang sudah dikonfirmasi tetap selamat jika satu node
hilang. Pembuatan topik otomatis dimatikan: setiap topik didefinisikan di `deploy/strimzi/base/topics.yaml` dan
dijelaskan di `contracts/events/README.md`. Setiap layanan yang memakai Kafka memiliki penggunanya sendiri dengan hak
akses minimum di `deploy/strimzi/base/users.yaml`.

KEDA juga memilikinya: `keda`, dengan Describe pada grup `projector`, `projector-segments`, dan `wavearchive` serta
pada topik-topiknya, dan tidak lebih dari itu, sehingga KEDA membaca offset yang sudah di-commit dan offset akhir
tetapi tidak dapat membaca pesan maupun bergabung dengan atau mereset sebuah grup. Sertifikatnya sampai ke
`kaldera-platform` seperti sertifikat layanan (ExternalSecret `kafka-user-keda`), dan di sana dibaca oleh
TriggerAuthentication `kafka-keda`; tidak ada pod yang me-mount-nya. Operator KEDA terhubung dari namespace `keda`,
yang tidak memiliki NetworkPolicy, dan listener internal (9093) menerima setiap namespace, sehingga tidak ada
kebijakan yang perlu diubah untuknya.

Sebelum produksi: tetapkan versi Kafka ke versi yang didukung rilis Strimzi, pastikan versi API Strimzi sesuai dengan
CRD yang terpasang, dan tentukan ukuran broker serta penyimpanan dari rencana kapasitas (nilai di sini untuk
percontohan).

## Data lokasi

Berkas `config/` di overlay kantor menjadi ConfigMap, dengan hash isi pada namanya sehingga setiap perubahan
memperbarui pod yang memakainya secara bertahap. Berkas ini adalah data lokasi, bukan kode. Pemasangan dapat
dimulai dengan berkas ini apa adanya, kosong, lalu diisi di konsol.

| Berkas | ConfigMap | Dipakai oleh | Cara membuatnya |
|---|---|---|---|
| `inventory.json` | `stream-inventory` | registri, hanya saat pertama kali dimulai | Isi awal inventaris aliran. Setelah itu salinan di registri yang menjadi acuan: impor inventaris SeisComP atau StationXML di halaman Inventaris stream pada aplikasi Stasiun (atau `inventory import -format seiscomp -in <file> -apply`), dan simpan snapshot dengan `inventory export`. Ingest, fdsnws, dataapi, QC, dan health mengikuti inventaris registri dalam 30 detik; ingest menolak unggahan bentuk gelombang selama inventaris itu kosong. |
| `network.json` | `registry-seed` | registri, hanya saat pertama kali dimulai | Tempat-tempat milik observatorium (Site dengan peran, [platform-model.md](../architecture/platform-model.md)). Berkas di sini hanya berisi satu organisasi dan satu unit: gunung api, jaringan, dan stasiun ditambahkan di konsol ([Pemasangan pertama](#pemasangan-pertama)). Ubahlah jika ingin memulai dari jaringan yang sudah disiapkan. |
| `health.json` | `health-config` | health, hanya saat pertama kali dimulai | Isi awal aturan kesehatan (pemilik lapisan, batas data basi, batas lag Kafka, kesegaran produk turunan). Setelah itu aturan menjadi pengaturan di basis data health, yang diubah di konsol tanpa memulai ulang. |

Stasiun telemetri tidak memiliki berkas. Ingest, dataapi, dan device membacanya dari registri
(`STATIONS_REGISTRY_URL`) setiap 30 detik, dengan `platform/stations-registry-token` dari OpenBao (token layanan IAM
yang boleh membaca setiap jaringan): setiap tempat stasiun yang belum dipensiunkan, dengan kanal telemetri
(`telemetry_channel_id` dan satuan) dari kanal sensor pada instrumen yang terpasang di sana. Stasiun atau kanal yang
ditambahkan di konsol diterima dalam 30 detik. Jika registri tidak dapat dijangkau, daftar terakhir tetap dipakai;
layanan yang belum pernah membacanya tidak mengenal stasiun apa pun dan menolak datanya.

Gateway juga tidak memiliki berkas pemetaan. Berkas setiap gateway (`deploy/systemd/gateway-a.example.json`) hanya
memuat hal yang bersifat lokal baginya: id-nya, sumber-sumbernya (alamat setiap server Scream! atau SeedLink),
direktori datanya, alamat statusnya, serta alamat ingest dan device milik platform. Apa yang dibacanya ada di
registri, dan diedit di halaman Gateway pada konsol (tab Pemetaan): pemetaan aliran setiap sumber (ID sistem dan ID
aliran Scream!, atau kode SEED SeedLink, ke SID), stasiun, selektor, dan waktu mulai sumber SeedLink, aliran canary,
dan tautan yang diperiksanya dengan probe. Layanan perangkat menyajikannya kepada gateway sebagai desired state
(`GET /v1/gateways/{id}/desired-state`) dan gateway menerapkan perubahan dalam 10 detik, tanpa memulai ulang; blok
yang disimpannya dari aliran yang tadinya belum dipetakan dikirimkan saat itu. Pemetaan pertama berasal dari
`screamcap map` (atau `inventory scream-map`), yang keluarannya menjadi isi `PUT /v1/gateways/{id}/sources/{source}`
milik registri; gateway itu sendiri ditambahkan di halaman Pemasangan pertama, di isi awal registri, atau dengan `POST /v1/gateways`.

Koordinat stasiun merupakan data terklasifikasi (`restricted`). ConfigMap ini dapat dibaca siapa pun yang memiliki
akses baca ke namespace tersebut; batasi akses itu hanya untuk operator platform.

Data induk yang dimasukkan orang di aplikasi (gunung api dan penyetelannya, akses, tim piket, kontak peringatan,
penyiapan lahar dan gas) berpindah antarlokasi sebagai bundel yang ditinjau: lihat [Bundel data lokasi](site-data.md).

## Video langsung

Relay video langsung ([kamera](../measurements/cameras.md)) memerlukan, selain kunci-kuncinya di OpenBao, sebuah alamat di
jaringan kantor yang dapat dijangkau browser penonton pada port 8189 (UDP dan TCP). Isi alamat itu di overlay kantor,
baik di Service `live-relay-media` maupun di `MTX_WEBRTCADDITIONALHOSTS`. Video kamera ditarik melalui TCP.

Di bare metal, alamat itu berasal dari pool `office-lan-fixed` milik MetalLB (`deploy/cluster/argocd/metallb.yaml`).
Pool itu memuat setiap alamat yang dikonfigurasikan pada sesuatu di luar kluster, dan tidak membagikan apa pun dengan
sendirinya, sehingga tidak ada Service yang dapat mengambil alamat itu lebih dahulu (placeholder):

| Alamat | Service | Dikonfigurasi di luar kluster pada |
|---|---|---|
| 10.20.0.60 | ingress-nginx (konsol dan API) | DNS LAN untuk host konsol dan API |
| 10.20.0.61 | SeedLink | SeisComP dan klien SeedLink lain |
| 10.20.0.62 | mTLS ingest | alamat ingest pada gateway |
| 10.20.0.63 | mTLS device | alamat device pada gateway |
| 10.20.0.64 | cadangan | |
| 10.20.0.65 | bootstrap federasi Kafka | rute dan aturan firewall wilayah nasional |
| 10.20.0.66 | Headscale | penerusan di router |
| 10.20.0.67 | media relay video langsung | `MTX_WEBRTCADDITIONALHOSTS` (browser penonton) |

Pool `office-lan` (10.20.0.70 sampai 10.20.0.89) dibagikan secara berurutan, hanya untuk alamat federasi per broker
milik Strimzi, yang diketahui klien dari bootstrap. Dua puluh alamat memberi ruang untuk menambah broker. Setiap
Service memiliki alamatnya sendiri; ubah alamat di overlay dan di semua tempat di luar yang menyebutnya secara
bersamaan.

## OpenStack

Platform yang sama di cloud OpenStack: VM sebagai ganti server, Octavia sebagai ganti kube-vip dan MetalLB, Cinder dan
S3 milik cloud sebagai ganti Rook-Ceph. Selebihnya (operator, gelombang sinkronisasi, OpenBao, platform) sama dengan
pemasangan bare-metal.

Kedua profil memakai satu set manifes. `deploy/gitops/root-openstack.yaml` menunjuk ke `deploy/gitops/openstack`, yang
mengambil setiap aplikasi di `deploy/gitops/apps`, menghilangkan MetalLB, pool-nya, dan Rook-Ceph, serta menambahkan
cloud controller manager, Cinder CSI, dan StorageClass. Aplikasi yang memuat penyimpanan, alamat, atau kunci
penyimpanan objek (data, streaming, platform, remote-access, secrets) menunjuk ke overlay di bawah
`deploy/openstack/`, sehingga aplikasi yang ditambahkan ke `deploy/gitops/apps` sampai ke kedua profil. Nilai-nilai
lokasi berada di satu komponen kustomize, `deploy/openstack/profile`: sebuah ConfigMap yang tidak pernah diterapkan,
dan disalin ke manifes melalui replacements. StorageClass-nya adalah `cinder-ssd` (basis data, Kafka, Headscale) dan
`cinder-standard` (bawaan); keduanya mempertahankan volume saat claim dihapus, mengizinkan perluasan, dan melakukan
bind pada consumer pertama, sehingga volume dibuat di zona node-nya. `make check` juga me-render overlay OpenStack.

### Yang disediakan pusat data

| Apa | Dipakai untuk |
|---|---|
| Proyek dengan kuota untuk 3 VM control plane, N worker, volumenya, dan sekitar 8 load balancer | kluster |
| Nova, dengan sedikitnya tiga hypervisor (anti-affinity) dan idealnya tiga availability zone | VM |
| Image Glance dengan containerd, kubeadm, kubelet, dan kubectl dari versi Kubernetes yang dipilih (image-builder) | setiap node |
| Jaringan Neutron: provider network yang dirutekan pusat data, atau tenant network dengan router | node dan VIP |
| MTU jaringan itu, dan alamat di luar allocation pool untuk VIP API dan Service yang dipublikasikan | kubeadm, CNI, `profile/values.yaml` |
| Octavia dengan provider ovn (listener UDP, serta health monitor TCP dan UDP-CONNECT, yang memerlukan ovn-octavia-provider versi baru); amphora jika ovn tidak ditawarkan | setiap Service LoadBalancer |
| Cinder dengan dua tipe volume, cepat (SSD atau NVMe) dan standar | StorageClass |
| Endpoint S3 (Ceph RGW atau Swift s3api) dan kredensial EC2, satu per consumer, dengan bucket yang sudah dibuat | arsip, segmen, registri, rilis, Loki, cadangan PostgreSQL |
| Application credential untuk proyek itu (peran untuk mengelola load balancer, volume, dan port) dan CA milik API | OpenTofu, cloud controller manager, Cinder CSI, CAPO |
| Keterjangkauan Harbor, Forgejo, NTP, dan DNS dari VM | pemasangan air-gapped |

### Langkah-langkah

1. **Bundel (sisi yang terhubung ke internet).** Tetapkan versi di lock, lalu `deploy/mirror/bundle.sh export <dir>`:
   setiap image sebagai arsip OCI, setiap chart, manifes rilis Cluster API, provider OpenStack untuk OpenTofu, lock,
   dan `SHA256SUMS`. `bundle.sh list` menampilkan isi lock dan apa yang versinya belum ditetapkan; `--dry-run`
   menampilkan perintah-perintahnya. Bawa direktori itu ke dalam.
2. **Impor (di dalam).** `deploy/mirror/bundle.sh import <dir> harbor.local` memeriksa setiap checksum, menolak entri
   yang versinya belum ditetapkan, dan melakukan push image ke `harbor.local/mirror-<registry>/<path>`, chart ke
   `oci://harbor.local/charts`, dan manifes ke `harbor.local/manifests/<name>:<version>` (skopeo, helm, oras; masuk ke
   Harbor lebih dahulu). Arahkan OpenTofu ke provider itu dengan `filesystem_mirror` di `~/.tofurc` untuk
   `<dir>/tofu-providers`.
3. **VM (OpenTofu).** Di `deploy/openstack/tofu`: salin `terraform.tfvars.example` ke `terraform.tfvars` (diabaikan
   oleh git) dan isi nilai-nilai lokasi; kredensial berasal dari entri `clouds.yaml` yang disebut oleh `cloud`, tidak
   pernah dari berkas di repositori. `tofu init && tofu apply`. Perintah ini membuat jaringan (atau memakai
   `existing_network_id`), security group yang hanya membuka SSH dan API untuk `admin_cidrs`, etcd di antara control
   plane, kubelet, NodePort dari subnet kluster, dan port CNI (`cni`: Cilium secara bawaan, atau Calico), server group
   anti-affinity untuk control plane, VM (boot dari volume, tersebar di zona-zona), dan load balancer API
   (`octavia_provider`: ovn secara bawaan, atau amphora). cloud-init memercayai CA internal, mengirim setiap penarikan
   image melalui Harbor (`hosts.toml` containerd dengan CA itu), dan mengatur NTP. Simpan state di backend di dalam
   pusat data; state itu tidak memuat rahasia.
4. **Kubernetes (kubeadm).** Di VM control plane pertama,
   `kubeadm init --config deploy/openstack/cluster/kubeadm-config.yaml --upload-certs` dengan endpoint dan alamat node
   dari `tofu output`, lalu gabungkan dua control plane lainnya dan para worker. Tidak ada kube-vip: alamat API adalah
   VIP Octavia. Pasang Cilium dari chart di Harbor dalam mode VXLAN. Jaringan Neutron sering ber-MTU 1450 (dengan
   VXLAN atau Geneve di bawahnya), bukan 1500, dan Cilium mengambil MTU dari antarmuka VM, yang hanya benar jika DHCP
   Neutron mengaturnya. Agar pasti, isi `MTU` Cilium dengan `tofu output network_mtu`, yaitu MTU Neutron; Cilium
   mengurangkan sendiri 50 byte miliknya. Dengan Calico (`cni = "calico"`), isi `calicoNetwork.mtu` dengan
   `tofu output pod_mtu`, yaitu MTU Neutron dikurangi `cni_overhead`. Node tetap memiliki taint
   `node.cloudprovider.kubernetes.io/uninitialized` sampai langkah berikutnya.
5. **Penyedia cloud (bootstrap, sekali).** Buat `kube-system/cloud-config` secara manual dengan `cloud.conf` dan
   `ca.crt` dalam bentuk yang ditulis `deploy/openstack/secrets/cloud-config.yaml`, dari application credential (baca
   dari berkas di luar git, `kubectl create secret generic --from-file`). Render chart cloud controller manager dan
   Cinder CSI dari Harbor dengan nilai di `deploy/gitops/openstack` lalu terapkan, dan terapkan
   `deploy/openstack/storage`. ArgoCD mengambil alih semuanya kemudian.
6. **Nilai lokasi.** Isi `deploy/openstack/profile/values.yaml` (StorageClass cepat, endpoint S3 untuk cadangan
   PostgreSQL dan alamat di baliknya untuk kebijakan egress layanan, VIP, dan dengan amphora `nodeCIDR` =
   `tofu output node_cidr`), tipe volume di `deploy/openstack/storage/storageclasses.yaml`, serta
   `cluster.name`/`clusterID` di kedua aplikasi OpenStack jika proyek itu memuat lebih dari satu kluster. Placeholder
   milik overlay kantor sendiri (langkah 5 pada pemasangan bare-metal) tetap berlaku.
7. **GitOps.** Pasang ArgoCD dari chart di Harbor, lalu
   `kubectl apply -f deploy/gitops/apps/project.yaml -f deploy/gitops/root-openstack.yaml`. Gelombangnya sama seperti
   di bare metal, dengan `openstack-cloud-controller-manager`, `cinder-csi`, dan `storage-classes` di gelombang -3
   sebagai ganti MetalLB, dan tanpa Rook-Ceph maupun pool MetalLB.
8. **OpenBao.** Selain kunci-kunci bare-metal, isi `openstack/cloud` (`auth-url`, `region`,
   `application-credential-id`, `application-credential-secret`, `ca.crt`, `lb-subnet-id` dari
   `tofu output lb_subnet_id`, dan `lb-provider=amphora` hanya dengan amphora: jika tidak ada, berarti ovn) dan
   `objectstore/<consumer>` untuk archive, registry, segments, releases, dan loki (`endpoint` sebagai host:port,
   `access-key`, `secret-key`) serta pg-backup (hanya kunci). Jika sertifikat S3 milik cloud bukan dari CA internal,
   tambahkan CA-nya ke `pki/region-ca` (bundel yang dipercaya setiap klien). ExternalSecret `cloud-config` kemudian
   menjaga agar Secret bootstrap itu tetap mutakhir.

### Load balancer di Octavia

Setiap Service LoadBalancer mendapat load balancer Octavia internal pada VIP tetapnya (`loadBalancerIP` dari
`profile/values.yaml`) dan sebuah health monitor, sehingga hanya node yang memiliki pod siap yang menerima lalu
lintas.

**ovn (bawaan).** OVN melakukan load balancing di dalam jaringan virtual itu sendiri, tanpa VM, dan mempertahankan
alamat klien: dengan `externalTrafficPolicy: Local` (setiap Service yang dipublikasikan, dan ingress-nginx di profil
OpenStack), pod melihat klien yang sebenarnya. Itulah yang diperlukan NetworkPolicy LAN (SeedLink dari LAN, listener
mTLS dari gateway) dan STUN Headscale, sehingga semuanya bekerja seperti di bare metal. Batasannya:

- Hanya L4: tanpa kebijakan L7, tanpa terminasi TLS, tanpa protokol PROXY, tanpa batas waktu idle (anotasi batas waktu
  dilewati), dan `SOURCE_IP_PORT` adalah satu-satunya metode penyeimbangannya (`lb-method` di `cloud.conf`, dan di
  load balancer API milik OpenTofu).
- Health monitor (TCP, UDP-CONNECT) bergantung pada versi ovn-octavia-provider; pada versi lama, pembuatan load
  balancer dengan monitor akan gagal. Periksa sebelum percontohan, dan isi `create-monitor=false` di `cloud.conf` jika
  versi itu tidak memilikinya.
- Tanpa allowed CIDR. Alamat klien sampai ke node, sehingga cloud controller manager (`manage-security-groups=true`,
  diisi untuk ovn) membuka NodePort setiap Service pada port node hanya untuk `loadBalancerSourceRanges`-nya;
  NetworkPolicy memeriksa lagi di dalam kluster.

**amphora (opsional).** Sertakan komponen `deploy/openstack/amphora` di `deploy/openstack/platform` dan
`deploy/gitops/openstack`, dan isi `lb-provider=amphora` di OpenBao. Amphora menjadi proxy untuk setiap koneksi,
sehingga pod melihat alamat amphora di subnet kluster. Komponen itu mengaktifkan protokol PROXY antara Octavia dan
ingress-nginx, dan mengizinkan `nodeCIDR` di NetworkPolicy SeedLink dan mTLS; `loadBalancerSourceRanges` kemudian
menyaring sebagai allowed CIDR pada listener. Melalui amphora, STUN Headscale melihat amphora, sehingga klien memakai
relay melalui DERP (443). Setiap load balancer berupa dua VM kecil; perhitungkan dalam kuota.

| Service | Port | Catatan |
|---|---|---|
| ingress-nginx | 80, 443/TCP | alamat klien dari `externalTrafficPolicy: Local` (ovn) atau protokol PROXY (amphora); batas waktu idle 30 menit untuk ekspor dan unduhan agen dengan amphora |
| `seedlink` | 18000/TCP | kebijakan LAN mengizinkan LAN, dan dengan amphora juga `nodeCIDR`; batas waktu idle satu jam dengan amphora |
| `ingest-mtls`, `device-mtls` | 443/TCP | TLS diteruskan apa adanya; hanya alamat gateway yang dapat lewat (security group dengan ovn, allowed CIDR dengan amphora) |
| `live-relay-media` | 8189/UDP dan 8189/TCP | listener UDP Octavia; VIP dan `MTX_WEBRTCADDITIONALHOSTS` keduanya dari `liveRelayIP` |
| `headscale` | 443/TCP, 3478/UDP | STUN melihat klien dengan ovn; batas waktu idle satu jam dengan amphora |
| Federasi Kafka | 9094/TCP | VIP bootstrap dari `kafkaFederationIP`; Strimzi menambahkan satu load balancer per broker |

Service yang memakai TCP dan UDP sekaligus (relay, Headscale) memerlukan rilis cloud controller manager yang mendukung
protokol campuran; pada rilis yang lebih lama, pecah masing-masing menjadi satu Service TCP dan satu Service UDP.

## Beberapa kluster (Cluster API)

Kluster kantor tidak memerlukan kluster manajemen. Ketika platform mengelola beberapa kluster, Cluster API dengan
provider OpenStack (CAPO) membuatnya dari `deploy/capi`:

1. Impor bundel (di atas); bundel itu membawa image dan manifes rilis Cluster API, CAPO, dan ORC. Salin berkas
   components dan `metadata.yaml` setiap provider dari `manifests/` di Harbor ke
   `/var/lib/kaldera/capi/<provider>/<version>/` di host yang menjalankan clusterctl, dan isi versinya di
   `deploy/capi/clusterctl.yaml`.
2. Di kluster manajemen (kluster kantor, atau kluster kecil yang dibuat dengan OpenTofu): pasang ORC dari manifesnya,
   lalu `clusterctl init --config deploy/capi/clusterctl.yaml --core cluster-api --bootstrap kubeadm --control-plane
   kubeadm --infrastructure openstack`. Image controller berasal dari Harbor.
3. Untuk setiap kluster: buat server group-nya (`openstack server group create --policy anti-affinity` untuk control
   plane, `soft-anti-affinity` untuk worker), simpan application credential-nya di OpenBao pada
   `openstack/capi-<name>` (`clouds.yaml`, `cacert`), isi variabel yang tercantum di bagian atas
   `cluster-template.yaml` (`WORKER_MIN` dan `WORKER_MAX` membatasi cluster-autoscaler), dan jalankan
   `clusterctl generate cluster <name> --target-namespace <name> --from deploy/capi/cluster-template.yaml | kubectl apply -f -`.
4. Setelah API-nya menjawab, lakukan bootstrap seperti di [OpenStack](#openstack), mulai dari langkah 4 tetapi tanpa
   `kubeadm init` dan penggabungan node, yang sudah dilakukan Cluster API (CNI, cloud-config, cloud controller manager,
   Cinder, ArgoCD dengan `root-openstack.yaml`).

cluster-autoscaler untuk setiap kluster berjalan di kluster manajemen, di namespace kluster itu, dan membaca kluster
workload melalui kubeconfig yang disimpan Cluster API. Komponen ini menambah worker selama ada pod yang tertunda dan
menghapus worker yang menganggur setelah 10 menit, tidak pernah di luar batas min dan max pada MachineDeployment.
