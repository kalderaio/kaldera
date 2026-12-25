locals {
  create_network = var.existing_network_id == ""
  network_id     = local.create_network ? openstack_networking_network_v2.cluster[0].id : var.existing_network_id
  subnet_id      = local.create_network ? openstack_networking_subnet_v2.cluster[0].id : var.existing_subnet_id
  subnet_cidr    = data.openstack_networking_subnet_v2.cluster.cidr
}

resource "openstack_networking_network_v2" "cluster" {
  count          = local.create_network ? 1 : 0
  name           = var.cluster_name
  admin_state_up = true
  mtu            = var.mtu
}

resource "openstack_networking_subnet_v2" "cluster" {
  count           = local.create_network ? 1 : 0
  name            = var.cluster_name
  network_id      = openstack_networking_network_v2.cluster[0].id
  cidr            = var.network_cidr
  ip_version      = 4
  dns_nameservers = var.dns_nameservers
  allocation_pool {
    start = var.allocation_pool.start
    end   = var.allocation_pool.end
  }
}

resource "openstack_networking_router_v2" "cluster" {
  count               = local.create_network && var.external_network_id != "" ? 1 : 0
  name                = var.cluster_name
  external_network_id = var.external_network_id
}

resource "openstack_networking_router_interface_v2" "cluster" {
  count     = length(openstack_networking_router_v2.cluster)
  router_id = openstack_networking_router_v2.cluster[0].id
  subnet_id = openstack_networking_subnet_v2.cluster[0].id
}

data "openstack_networking_network_v2" "cluster" {
  network_id = local.network_id
}

data "openstack_networking_subnet_v2" "cluster" {
  subnet_id = local.subnet_id
}
