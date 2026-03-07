# Future Ideas & Enhancements

This document captures ideas for future development that are out of scope for the current phase but worth tracking.

## VPS Provisioning with Terraform

**Status:** Future enhancement
**Current State:** dns-external plugin assumes VPS already exists and is accessible
**Desired State:** Fully automated VPS provisioning using Terraform

### Motivation
Currently, the dns-external plugin configures an existing VPS (e.g., on Digital Ocean). For a complete end-to-end automation story, we should provision the VPS itself.

### Implementation Approach

1. **Add Terraform support to dns-external plugin:**
   - Use Digital Ocean Terraform provider
   - Provision droplet with public IP
   - Configure firewall rules (allow SSH, DNS ports 53/53)
   - Set up SSH keys for access

2. **Required secrets:**
   - Digital Ocean API token (user-provided secret)
   - SSH public key for VPS access

3. **Terraform outputs:**
   - VPS public IP address
   - VPS hostname/FQDN

4. **Variable resolution:**
   - Ansible playbook uses Terraform output for VPS IP
   - Dynamic inventory generated from Terraform state

### Example Structure

```
plugins/dns-external/
├── manifest.yml
├── terraform/
│   ├── main.tf           # Provision DO droplet
│   ├── variables.tf      # DO API token, SSH key, etc.
│   └── outputs.tf        # Public IP, hostname
├── ansible/
│   └── playbook.yml      # Configure Knot DNS (uses TF output)
└── schema/
    ├── user_config.json  # Domain name, tunnel type
    └── secrets.json      # DO API token, SSH keys
```

### Benefits
- Zero manual setup required
- Reproducible infrastructure
- Easy to destroy and recreate
- Consistent with Conductor's IaC philosophy

### Challenges
- Requires cloud provider API credentials
- Cost implications (user pays for VPS)
- Different users may prefer different providers (DO, Linode, Vultr, AWS Lightsail)
- Need to handle existing VPS scenario (migration path)

### Multi-Provider Support (Future++)

Long-term, support multiple VPS providers:
- Digital Ocean (via terraform-provider-digitalocean)
- Linode (via terraform-provider-linode)
- Vultr (via terraform-provider-vultr)
- AWS Lightsail (via terraform-provider-aws)

User selects provider during configuration interview.

### Related Documents
- [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - Section 7 (Terraform execution)
- [PRODUCT_REQUIREMENTS.md](./PRODUCT_REQUIREMENTS.md) - UC-2 (plugin dependencies)

---

## Other Future Ideas

### Plugin Marketplace
- Public plugin registry with search/discovery
- Plugin ratings and reviews
- Digital signatures from trusted authors
- Automated security scanning

### Advanced Capability System
- Capability versioning with compatibility checks
- Multiple providers for same capability (user selects at runtime)
- Capability health monitoring and automatic failover

### Plugin Updates & Rollback
- In-place plugin updates
- Automatic rollback on failure
- Blue/green deployment for plugins
- Canary deployments with gradual rollout

### Enhanced UI
- Visual plugin dependency graph
- Real-time deployment logs with syntax highlighting
- Interactive troubleshooting wizard
- Plugin configuration import/export

### Multi-Node Support
- Distribute plugins across multiple Proxmox nodes
- Load balancing and high availability
- Automatic failover for critical services
- Geographic distribution for low latency
