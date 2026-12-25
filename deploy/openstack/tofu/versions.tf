terraform {
  required_version = ">= 1.5"
  required_providers {
    openstack = {
      source  = "terraform-provider-openstack/openstack"
      version = "~> 3.0"
    }
  }
}

# Credentials never go in these files: the provider reads the clouds.yaml entry named by var.cloud (or the OS_*
# environment), with an application credential kept outside the repository.
provider "openstack" {
  cloud = var.cloud
}
