# Minimal test terraform file for path-with-spaces testing
# This plugin exists solely to test that Conductor can handle paths with spaces

resource "null_resource" "test" {
  provisioner "local-exec" {
    command = "echo 'Test plugin with spaces in path'"
  }
}
