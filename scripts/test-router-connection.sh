#!/usr/bin/env bash
#
# Test ISP Router Connectivity and API Access
#
# This script validates that the router is accessible and the API is working
# before running Ansible playbooks.
#
# Usage:
#   ./scripts/test-router-connection.sh
#   or: bash scripts/test-router-connection.sh

set -euo pipefail

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
ROUTER_IP="${ROUTER_IP:-192.168.0.1}"
ROUTER_USER="${ROUTER_USER:-admin}"

# Function to print section headers
section() {
    echo -e "\n${BLUE}===${NC} $1"
}

# Function to print success
success() {
    echo -e "${GREEN}✓${NC} $1"
}

# Function to print error
error() {
    echo -e "${RED}✗${NC} $1"
}

# Function to print warning
warning() {
    echo -e "${YELLOW}⚠${NC} $1"
}

# Main tests
main() {
    echo -e "${BLUE}╔════════════════════════════════════════╗${NC}"
    echo -e "${BLUE}║  ISP Router Connection Test           ║${NC}"
    echo -e "${BLUE}╚════════════════════════════════════════╝${NC}"
    echo ""
    echo "Testing router at: https://${ROUTER_IP}"
    echo ""

    local failed=0

    # Test 1: Network connectivity
    section "Test 1: Network Connectivity"
    if ping -c 2 -W 2 "${ROUTER_IP}" >/dev/null 2>&1; then
        success "Router is reachable via ping"
    else
        error "Cannot ping router at ${ROUTER_IP}"
        warning "Make sure you're on the same network or connected via VPN"
        ((failed++))
    fi

    # Test 2: HTTPS port
    section "Test 2: HTTPS Port (443)"
    if timeout 5 bash -c "echo >/dev/tcp/${ROUTER_IP}/443" 2>/dev/null; then
        success "HTTPS port 443 is open"
    else
        error "Cannot connect to HTTPS port on ${ROUTER_IP}:443"
        warning "Firewall or router may be blocking access"
        ((failed++))
    fi

    # Test 3: HTTPS response
    section "Test 3: HTTPS Response"
    response=$(curl -s -k -w "%{http_code}" -o /dev/null --max-time 5 "https://${ROUTER_IP}/" 2>/dev/null || echo "000")
    if [[ "$response" =~ ^(301|302|200)$ ]]; then
        success "Router web interface responds (HTTP $response)"
    else
        error "Router not responding correctly (HTTP $response)"
        warning "Router may be rebooting or web interface is disabled"
        ((failed++))
    fi

    # Test 4: Login page
    section "Test 4: Login Page Access"
    if curl -s -k -m 5 "https://${ROUTER_IP}/login.html" 2>/dev/null | grep -q "Administrator"; then
        success "Login page is accessible"
    else
        error "Cannot access login page"
        warning "Web interface may be disabled or different router model"
        ((failed++))
    fi

    # Test 5: API endpoint
    section "Test 5: API Endpoint"
    if curl -s -k -m 5 "https://${ROUTER_IP}/cgi/cgi_action" 2>/dev/null | grep -q "444"; then
        success "API endpoint responds (expecting 444 for unauthenticated request)"
    else
        warning "API endpoint response unexpected (may still work)"
    fi

    # Test 6: Check for router password in environment
    section "Test 6: Credentials"
    if [ -n "${ROUTER_PASSWORD:-}" ]; then
        success "Router password found in environment"

        # Test 7: Try authentication
        section "Test 7: Authentication Test"
        echo "Attempting login..."

        # Try to login
        login_response=$(curl -s -k -w "\n%{http_code}" -X POST \
            -d "username=${ROUTER_USER}&password=${ROUTER_PASSWORD}" \
            "https://${ROUTER_IP}/cgi/cgi_action" 2>/dev/null || echo "000")

        http_code=$(echo "$login_response" | tail -1)

        if [ "$http_code" = "200" ]; then
            success "Authentication successful!"

            # Extract session cookie
            session=$(echo "$login_response" | grep -i "Set-Cookie" | cut -d: -f2 | cut -d\; -f1 || echo "")
            if [ -n "$session" ]; then
                success "Session cookie obtained"

                # Test 8: API read operation
                section "Test 8: API Read Test"
                dhcp_config=$(curl -s -k -H "Cookie: $session" \
                    "https://${ROUTER_IP}/cgi/cgi_get?Object=Device.DHCPv4.Server.Pool.1&Enable=&MinAddress=&MaxAddress=" \
                    2>/dev/null || echo "")

                if echo "$dhcp_config" | grep -q "MinAddress"; then
                    success "Successfully read DHCP configuration from API"

                    # Extract and display DHCP range
                    min_addr=$(echo "$dhcp_config" | grep -o '"MinAddress"[^,]*' | cut -d\" -f4 || echo "unknown")
                    max_addr=$(echo "$dhcp_config" | grep -o '"MaxAddress"[^,]*' | cut -d\" -f4 || echo "unknown")
                    echo "   Current DHCP range: ${min_addr} - ${max_addr}"
                else
                    error "Failed to read configuration from API"
                    ((failed++))
                fi

                # Logout
                curl -s -k -X POST -H "Cookie: $session" \
                    "https://${ROUTER_IP}/cgi/cgi_action?Action=Logout" \
                    >/dev/null 2>&1 || true
            else
                warning "Could not extract session cookie"
            fi
        else
            error "Authentication failed (HTTP $http_code)"
            warning "Check router password in vault"
            ((failed++))
        fi
    else
        warning "Router password not in environment"
        echo "   To test authentication, set ROUTER_PASSWORD environment variable:"
        echo "   export ROUTER_PASSWORD='your-password'"
        echo "   ./scripts/test-router-connection.sh"
    fi

    # Summary
    echo ""
    echo -e "${BLUE}╔════════════════════════════════════════╗${NC}"
    echo -e "${BLUE}║  Test Summary                          ║${NC}"
    echo -e "${BLUE}╚════════════════════════════════════════╝${NC}"
    echo ""

    if [ $failed -eq 0 ]; then
        success "All tests passed!"
        echo ""
        echo "Your router is ready for Ansible management."
        echo ""
        echo "Next steps:"
        echo "  1. Add router password to vault: just manage-secrets"
        echo "  2. Review configuration: vim playbooks/isp_router.yml"
        echo "  3. Test with dry-run: just router-status"
        echo "  4. Apply configuration: just router-config"
        exit 0
    else
        error "Some tests failed ($failed failures)"
        echo ""
        echo "Please resolve the issues above before running Ansible."
        echo ""
        echo "Common issues:"
        echo "  - Not on same network as router"
        echo "  - VPN/SSH tunnel not configured"
        echo "  - Router web interface disabled"
        echo "  - Wrong router IP address"
        echo "  - Firewall blocking access"
        exit 1
    fi
}

# Run main function
main
