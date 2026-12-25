# deploy/openstack

The OpenStack profile: OpenTofu for the VMs and the API load balancer (`tofu/`), kubeadm for VMs (`cluster/`), the
site's values (`profile/`), the StorageClasses (`storage/`), the overlays the GitOps profile
(`deploy/gitops/openstack`) points at, and `amphora/`, the component for Octavia's amphora provider (ovn is the
default). See [docs/operations/deployment.md](../../docs/operations/deployment.md#openstack).
