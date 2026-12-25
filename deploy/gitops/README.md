# deploy/gitops

ArgoCD project and applications, applied in sync waves: [docs/operations/deployment.md](../../docs/operations/deployment.md#sync-waves).
`root.yaml` installs `apps/` (bare metal); `root-openstack.yaml` installs `openstack/`: the same applications for an
OpenStack cloud, without MetalLB and Ceph and with the cloud controller, Cinder CSI and StorageClasses
([docs/operations/deployment.md](../../docs/operations/deployment.md#openstack)).
