#!/bin/bash
# Authentik Health Check Script
# Usage: authentik-health-check

set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo "=== Authentik Health Check ==="
echo ""

# Check if running
echo -n "1. Checking Docker containers... "
if docker compose -f /opt/authentik/docker-compose.yml ps | grep -q "Up"; then
    echo -e "${GREEN}✓${NC}"
else
    echo -e "${RED}✗ Not running${NC}"
    exit 1
fi

# Check PostgreSQL
echo -n "2. Checking PostgreSQL... "
if docker compose -f /opt/authentik/docker-compose.yml exec -T postgresql pg_isready -U authentik &>/dev/null; then
    echo -e "${GREEN}✓${NC}"
else
    echo -e "${RED}✗ Not healthy${NC}"
fi

# Check Redis
echo -n "3. Checking Redis... "
if docker compose -f /opt/authentik/docker-compose.yml exec -T redis redis-cli ping | grep -q PONG; then
    echo -e "${GREEN}✓${NC}"
else
    echo -e "${RED}✗ Not healthy${NC}"
fi

# Check Authentik server
echo -n "4. Checking Authentik web server... "
if curl -sf http://localhost:9000/ &>/dev/null; then
    echo -e "${GREEN}✓${NC}"
else
    echo -e "${YELLOW}⚠ Not responding${NC}"
fi

# Check LDAP outpost
echo -n "5. Checking LDAP outpost (port 389)... "
if netstat -tln | grep -q ":389 "; then
    echo -e "${GREEN}✓${NC}"
else
    echo -e "${YELLOW}⚠ Not listening${NC}"
fi

# Container status
echo ""
echo "=== Container Status ==="
docker compose -f /opt/authentik/docker-compose.yml ps

# Recent logs
echo ""
echo "=== Recent Logs (last 20 lines) ==="
docker compose -f /opt/authentik/docker-compose.yml logs --tail=20

echo ""
echo "=== Health Check Complete ==="
