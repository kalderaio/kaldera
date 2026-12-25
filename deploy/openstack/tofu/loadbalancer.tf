# The Kubernetes API behind Octavia: kubeadm's controlPlaneEndpoint, in place of kube-vip on bare metal. TCP
# passthrough (the API server terminates TLS). amphora checks /readyz, so a member that lost etcd leaves the pool.
# ovn is L4 only: it balances by SOURCE_IP_PORT, checks only that the port answers (health monitors need a recent
# ovn-octavia-provider), takes no allowed CIDRs and has no idle timeouts. With ovn the clients' addresses reach the
# control planes, and the api security group rule (security.tf) admits only the cluster subnet and admin_cidrs.

resource "openstack_lb_loadbalancer_v2" "api" {
  name                  = "${var.cluster_name}-api"
  vip_subnet_id         = local.subnet_id
  vip_address           = var.api_vip_address == "" ? null : var.api_vip_address
  loadbalancer_provider = var.octavia_provider
}

resource "openstack_lb_listener_v2" "api" {
  name            = "${var.cluster_name}-api"
  loadbalancer_id = openstack_lb_loadbalancer_v2.api.id
  protocol        = "TCP"
  protocol_port   = 6443
  allowed_cidrs   = var.octavia_provider == "ovn" ? null : concat([local.subnet_cidr], var.admin_cidrs)
  # kubectl exec, logs -f and watches hold connections open.
  timeout_client_data = var.octavia_provider == "ovn" ? null : 3600000
  timeout_member_data = var.octavia_provider == "ovn" ? null : 3600000
}

resource "openstack_lb_pool_v2" "api" {
  name        = "${var.cluster_name}-api"
  listener_id = openstack_lb_listener_v2.api.id
  protocol    = "TCP"
  lb_method   = var.octavia_provider == "ovn" ? "SOURCE_IP_PORT" : "ROUND_ROBIN"
}

resource "openstack_lb_monitor_v2" "api" {
  pool_id        = openstack_lb_pool_v2.api.id
  type           = var.octavia_provider == "ovn" ? "TCP" : "HTTPS"
  url_path       = var.octavia_provider == "ovn" ? null : "/readyz"
  expected_codes = var.octavia_provider == "ovn" ? null : "200"
  delay          = 5
  timeout        = 3
  max_retries    = 3
}

resource "openstack_lb_member_v2" "api" {
  count         = 3
  pool_id       = openstack_lb_pool_v2.api.id
  address       = openstack_networking_port_v2.control_plane[count.index].all_fixed_ips[0]
  protocol_port = 6443
  subnet_id     = local.subnet_id
}
