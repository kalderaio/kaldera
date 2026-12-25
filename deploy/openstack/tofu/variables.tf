variable "cloud" {
  description = "Entry in clouds.yaml (or empty to use the OS_* environment)."
  type        = string
  default     = ""
}

variable "cluster_name" {
  description = "Prefix for every resource; also the Kubernetes cluster name."
  type        = string
  default     = "kaldera-office"
}

# Network: either an existing (provider) network and subnet, or a new tenant network with a router.

variable "existing_network_id" {
  description = "Use this network instead of creating one (for example a provider network the data centre routes)."
  type        = string
  default     = ""
}

variable "existing_subnet_id" {
  description = "Subnet of existing_network_id the nodes and load balancers use."
  type        = string
  default     = ""
}

variable "external_network_id" {
  description = "External network for the new network's router; empty creates no router."
  type        = string
  default     = ""
}

variable "network_cidr" {
  description = "CIDR of the new subnet."
  type        = string
  default     = "10.30.0.0/24"
}

variable "allocation_pool" {
  description = "Addresses Neutron hands out on the new subnet; keep the fixed load balancer VIPs outside it."
  type        = object({ start = string, end = string })
  default     = { start = "10.30.0.100", end = "10.30.0.250" }
}

variable "dns_nameservers" {
  description = "The data centre's resolvers, for the new subnet."
  type        = list(string)
  default     = []
}

variable "mtu" {
  description = "MTU of the new network; null takes Neutron's default for the network type."
  type        = number
  default     = null
}

# Who may connect.

variable "admin_cidrs" {
  description = "Networks allowed to reach the Kubernetes API and SSH."
  type        = list(string)
}

# Kubernetes pod network.

variable "cni" {
  description = "cilium (the default) or calico: opens exactly that CNI's ports between nodes."
  type        = string
  default     = "cilium"
  validation {
    condition     = contains(["calico", "cilium"], var.cni)
    error_message = "cni must be calico or cilium."
  }
}

variable "cni_overhead" {
  description = "Bytes the pod network's encapsulation adds (VXLAN or Geneve 50, IP-in-IP 20, WireGuard 80)."
  type        = number
  default     = 50
}

variable "pod_cidr" {
  description = "Pod network CIDR (as in kubeadm's podSubnet)."
  type        = string
  default     = "10.244.0.0/16"
}

variable "native_routing" {
  description = "The CNI routes pod addresses without encapsulation: allows them through Neutron's port security."
  type        = bool
  default     = false
}

# Machines.

variable "image_name" {
  description = "Glance image with containerd, kubeadm, kubelet and kubectl (built with image-builder)."
  type        = string
}

variable "control_plane_flavor" {
  type = string
}

variable "worker_flavor" {
  type = string
}

variable "worker_count" {
  type    = number
  default = 3
}

variable "availability_zones" {
  description = "Nova availability zones; machines are spread across them in turn."
  type        = list(string)
  default     = ["nova"]
}

variable "keypair" {
  description = "Nova keypair for the first SSH login (before SSH certificates are set up)."
  type        = string
}

variable "root_volume_size" {
  description = "Root volume size in GB."
  type        = number
  default     = 100
}

variable "control_plane_volume_type" {
  description = "Cinder volume type for control-plane root volumes (etcd wants low latency)."
  type        = string
  default     = "ssd"
}

variable "worker_volume_type" {
  type    = string
  default = "standard"
}

variable "strict_anti_affinity" {
  description = "anti-affinity (refuse to place two machines of a group on one hypervisor) instead of soft-anti-affinity."
  type        = bool
  default     = true
}

# Load balancer for the Kubernetes API.

variable "api_vip_address" {
  description = "Fixed VIP for the API load balancer, outside the allocation pool; empty lets Neutron choose."
  type        = string
  default     = ""
}

variable "octavia_provider" {
  description = "Octavia provider: ovn (the default; keeps the client's address) or amphora."
  type        = string
  default     = "ovn"
  validation {
    condition     = contains(["ovn", "amphora"], var.octavia_provider)
    error_message = "octavia_provider must be ovn or amphora."
  }
}

# Node bootstrap.

variable "harbor_host" {
  description = "Internal Harbor that containerd pulls every image through."
  type        = string
  default     = "harbor.local"
}

variable "internal_ca_pem" {
  description = "The internal CA certificate (public) that signs Harbor and the internal services."
  type        = string
}

variable "ntp_server" {
  type    = string
  default = "ntp.office.kaldera.lan"
}
