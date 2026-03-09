# Test plugin terraform file
# This plugin is used for integration testing of build artifacts

resource "null_resource" "test" {
  provisioner "local-exec" {
    command = "echo 'Test plugin deployed'"
  }
}
