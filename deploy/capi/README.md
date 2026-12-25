# deploy/capi

Cluster API on OpenStack (CAPO), for when the platform runs several clusters from one management cluster:

- `clusterctl.yaml`: providers from the air-gap bundle's manifests, controller images from Harbor;
- `cluster-template.yaml`: one workload cluster (OpenStackCluster with an Octavia API load balancer, a three-node
  KubeadmControlPlane, a MachineDeployment of workers, all nodes pulling through Harbor) and its cluster-autoscaler,
  bounded by the MachineDeployment's min and max annotations.

Steps and variables: [docs/operations/deployment.md](../../docs/operations/deployment.md#several-clusters-cluster-api).
