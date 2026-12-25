# Ingress rules only; Neutron's default egress rules stay. Octavia's health checks (and amphorae) reach NodePorts from
# the cluster subnet. With ovn, clients reach the NodePorts with their own address: the cloud controller manager
# (manage-security-groups) adds a security group per Service from its loadBalancerSourceRanges. NetworkPolicies sit
# behind both.

locals {
  cni_ports = {
    calico = [
      { protocol = "tcp", port = 179 },  # BGP
      { protocol = "udp", port = 4789 }, # VXLAN
      { protocol = "tcp", port = 5473 }, # Typha
    ]
    cilium = [
      { protocol = "udp", port = 8472 }, # VXLAN
      { protocol = "tcp", port = 4240 }, # health
      { protocol = "tcp", port = 4244 }, # Hubble server, read by Hubble Relay
    ]
  }
}

resource "openstack_networking_secgroup_v2" "node" {
  name        = "${var.cluster_name}-node"
  description = "Every Kubernetes node"
}

resource "openstack_networking_secgroup_v2" "control_plane" {
  name        = "${var.cluster_name}-control-plane"
  description = "Kubernetes control-plane nodes"
}

resource "openstack_networking_secgroup_rule_v2" "icmp" {
  security_group_id = openstack_networking_secgroup_v2.node.id
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = "icmp"
  remote_ip_prefix  = local.subnet_cidr
}

resource "openstack_networking_secgroup_rule_v2" "ssh" {
  for_each          = toset(var.admin_cidrs)
  security_group_id = openstack_networking_secgroup_v2.node.id
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = "tcp"
  port_range_min    = 22
  port_range_max    = 22
  remote_ip_prefix  = each.value
}

resource "openstack_networking_secgroup_rule_v2" "kubelet" {
  security_group_id = openstack_networking_secgroup_v2.node.id
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = "tcp"
  port_range_min    = 10250
  port_range_max    = 10250
  remote_group_id   = openstack_networking_secgroup_v2.node.id
}

resource "openstack_networking_secgroup_rule_v2" "nodeport" {
  for_each          = toset(["tcp", "udp"])
  security_group_id = openstack_networking_secgroup_v2.node.id
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = each.value
  port_range_min    = 30000
  port_range_max    = 32767
  remote_ip_prefix  = local.subnet_cidr
}

resource "openstack_networking_secgroup_rule_v2" "cni" {
  for_each          = { for p in local.cni_ports[var.cni] : "${p.protocol}-${p.port}" => p }
  security_group_id = openstack_networking_secgroup_v2.node.id
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = each.value.protocol
  port_range_min    = each.value.port
  port_range_max    = each.value.port
  remote_group_id   = openstack_networking_secgroup_v2.node.id
}

resource "openstack_networking_secgroup_rule_v2" "api" {
  for_each          = toset(concat([local.subnet_cidr], var.admin_cidrs))
  security_group_id = openstack_networking_secgroup_v2.control_plane.id
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = "tcp"
  port_range_min    = 6443
  port_range_max    = 6443
  remote_ip_prefix  = each.value
}

resource "openstack_networking_secgroup_rule_v2" "etcd" {
  security_group_id = openstack_networking_secgroup_v2.control_plane.id
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = "tcp"
  port_range_min    = 2379
  port_range_max    = 2380
  remote_group_id   = openstack_networking_secgroup_v2.control_plane.id
}
