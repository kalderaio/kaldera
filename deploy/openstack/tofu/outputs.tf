output "control_plane_endpoint" {
  description = "kubeadm controlPlaneEndpoint and the API certificate's SAN."
  value       = "${openstack_lb_loadbalancer_v2.api.vip_address}:6443"
}

output "control_plane_addresses" {
  value = openstack_networking_port_v2.control_plane[*].all_fixed_ips[0]
}

output "worker_addresses" {
  value = openstack_networking_port_v2.worker[*].all_fixed_ips[0]
}

output "lb_subnet_id" {
  description = "lb-subnet-id in OpenBao's openstack/cloud (Octavia VIPs for LoadBalancer Services)."
  value       = local.subnet_id
}

output "node_cidr" {
  description = "nodeCIDR in deploy/openstack/profile/values.yaml."
  value       = local.subnet_cidr
}

output "network_mtu" {
  description = "Cilium's MTU setting: the Neutron MTU, from which Cilium subtracts its own encapsulation."
  value       = data.openstack_networking_network_v2.cluster.mtu
}

output "pod_mtu" {
  description = "Calico's MTU setting (calicoNetwork.mtu): the Neutron MTU less the encapsulation overhead."
  value       = data.openstack_networking_network_v2.cluster.mtu - var.cni_overhead
}
