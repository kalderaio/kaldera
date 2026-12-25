locals {
  affinity = var.strict_anti_affinity ? "anti-affinity" : "soft-anti-affinity"
  user_data = templatefile("${path.module}/node-init.yaml.tftpl", {
    harbor_host     = var.harbor_host
    internal_ca_pem = var.internal_ca_pem
    ntp_server      = var.ntp_server
    audit_policy    = file("${path.module}/../../cluster/audit-policy.yaml")
  })
  pod_address_pairs = var.native_routing ? [var.pod_cidr] : []
}

data "openstack_images_image_v2" "node" {
  name        = var.image_name
  most_recent = true
}

resource "openstack_compute_servergroup_v2" "control_plane" {
  name     = "${var.cluster_name}-control-plane"
  policies = [local.affinity]
}

resource "openstack_compute_servergroup_v2" "worker" {
  name     = "${var.cluster_name}-worker"
  policies = ["soft-anti-affinity"]
}

resource "openstack_networking_port_v2" "control_plane" {
  count              = 3
  name               = "${var.cluster_name}-control-plane-${count.index}"
  network_id         = local.network_id
  security_group_ids = [openstack_networking_secgroup_v2.node.id, openstack_networking_secgroup_v2.control_plane.id]
  fixed_ip {
    subnet_id = local.subnet_id
  }
  dynamic "allowed_address_pairs" {
    for_each = local.pod_address_pairs
    content {
      ip_address = allowed_address_pairs.value
    }
  }
}

resource "openstack_networking_port_v2" "worker" {
  count              = var.worker_count
  name               = "${var.cluster_name}-worker-${count.index}"
  network_id         = local.network_id
  security_group_ids = [openstack_networking_secgroup_v2.node.id]
  fixed_ip {
    subnet_id = local.subnet_id
  }
  dynamic "allowed_address_pairs" {
    for_each = local.pod_address_pairs
    content {
      ip_address = allowed_address_pairs.value
    }
  }
}

resource "openstack_compute_instance_v2" "control_plane" {
  count             = 3
  name              = "${var.cluster_name}-control-plane-${count.index}"
  flavor_name       = var.control_plane_flavor
  key_pair          = var.keypair
  availability_zone = element(var.availability_zones, count.index)
  user_data         = local.user_data
  block_device {
    uuid                  = data.openstack_images_image_v2.node.id
    source_type           = "image"
    destination_type      = "volume"
    volume_size           = var.root_volume_size
    volume_type           = var.control_plane_volume_type
    boot_index            = 0
    delete_on_termination = true
  }
  network {
    port = openstack_networking_port_v2.control_plane[count.index].id
  }
  scheduler_hints {
    group = openstack_compute_servergroup_v2.control_plane.id
  }
  lifecycle {
    ignore_changes = [user_data, block_device] # a new image or init script must not replace a running node
  }
}

resource "openstack_compute_instance_v2" "worker" {
  count             = var.worker_count
  name              = "${var.cluster_name}-worker-${count.index}"
  flavor_name       = var.worker_flavor
  key_pair          = var.keypair
  availability_zone = element(var.availability_zones, count.index)
  user_data         = local.user_data
  block_device {
    uuid                  = data.openstack_images_image_v2.node.id
    source_type           = "image"
    destination_type      = "volume"
    volume_size           = var.root_volume_size
    volume_type           = var.worker_volume_type
    boot_index            = 0
    delete_on_termination = true
  }
  network {
    port = openstack_networking_port_v2.worker[count.index].id
  }
  scheduler_hints {
    group = openstack_compute_servergroup_v2.worker.id
  }
  lifecycle {
    ignore_changes = [user_data, block_device] # a new image or init script must not replace a running node
  }
}
