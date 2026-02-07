# Generating an Authentik API Token

Quick guide to create an API token for Mail Manager.

## Why Do You Need This?

Mail Manager uses the Authentik API to:
- Create users automatically
- Fetch user details (including aliases)
- Manage user attributes

Without an API token, these features won't work.

## Step-by-Step

### Method 1: Via Admin Interface (Recommended for Long-Lived Tokens)

### 1. Log in to Authentik

```
https://auth.example.net/if/admin
```

### 2. Navigate to Directory → Tokens

1. In the admin interface, click **Directory** in the left sidebar
2. Click **Tokens**
3. Click **Create** button (top right)

### 3. Create the Token

Fill in the form:

**Identifier:** `mail-manager-api`
- This is the label for the token
- Use a descriptive name

**User:** Select your admin user from dropdown

**Intent:** `API Token`
- Select "API" from the dropdown
- This grants full API access

**Expires:** (Expiration date field)
- Set to a far future date (e.g., `2030-01-01 00:00:00`)
- This gives you years before needing to regenerate
- You can also set it further if desired

**Description:** (optional)
- "Token for Mail Manager automated user creation"

Click **Create**

### 4. Copy the Token

After creation, you'll see the token details page or a popup.

⚠️ **IMPORTANT:** The token key will be shown. Copy it immediately - you won't be able to see it again!

Look for a field like:
```
Key: akapi_abc123def456...
```

Or it might show in a dialog box after creation.

Copy the entire token (starts with `akapi_`)

---

### Method 2: Via API (If Admin Interface Doesn't Work)

If the admin interface doesn't have long-lived token options, create one via API:

#### Step 1: Create a Short-Lived Token

1. Go to your **user icon** → **Settings** → **Tokens**
2. Click **Create Token**
3. Identifier: `temp`
4. Click **Create**
5. Copy the token (it expires in 30 minutes)

#### Step 2: Use It to Create a Long-Lived Token

```bash
# Replace TEMP_TOKEN with the token you just created
curl -k -X POST https://auth.example.net/api/v3/core/tokens/ \
  -H "Authorization: Bearer TEMP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "identifier": "mail-manager-api",
    "intent": "api",
    "expiring": false,
    "description": "Mail Manager API token"
  }' | jq

# Copy the "key" from the JSON response
```

The response will include the token key - copy it!

### 4. Copy the Token

⚠️ **IMPORTANT:** You'll only see the token once!

The token will look like:
```
akapi_abc123def456...
```

**Copy it immediately** - you won't be able to see it again.

### 5. Add Token to Vault

```bash
# From your infrastructure repo root
ansible-vault edit ansible/inventory/secrets.yml --vault-password-file .vault_pass
```

Add this line to the file:
```yaml
authentik_api_token: "akapi_abc123def456..."
```

Save and exit (`:wq` in vim, or `Ctrl+X` in nano).

### 6. Verify Token Works

```bash
# Test the API with your token
curl -k -H "Authorization: Bearer YOUR_TOKEN_HERE" \
  https://auth.example.net/api/v3/core/users/ | jq
```

You should see a JSON response with user data.

## Testing in Mail Manager

```bash
# Launch Mail Manager
just mail-manager
```

If the token is configured correctly:
- You'll see the main menu (no error screen)
- You can create users
- You can view user details

If the token is missing:
- You'll see a startup error screen
- It will tell you the token is missing
- Follow the instructions to add it

## Troubleshooting

### "Token not found in vault"

**Problem:** Token not added to secrets.yml

**Solution:**
```bash
ansible-vault edit ansible/inventory/secrets.yml --vault-password-file .vault_pass
# Add: authentik_api_token: "your-token"
```

### "401 Unauthorized" when creating users

**Problem:** Token is invalid or expired

**Solution:**
1. Go back to Authentik → Settings → Tokens
2. Delete the old token
3. Create a new token
4. Update vault with new token

### "Cannot connect to Authentik"

**Problem:** Network issue or Authentik is down

**Solution:**
```bash
# Check Authentik is running
ssh root@10.0.20.30 "docker ps | grep authentik"

# Test connectivity
curl -k https://auth.example.net
```

### Lost the token?

**Problem:** Didn't copy the token before closing the dialog

**Solution:**
1. Delete the old token in Authentik UI
2. Create a new token
3. Copy it this time!
4. Add to vault

## Security Notes

- **Token grants full API access** - treat it like a password
- Store only in encrypted Ansible vault
- Never commit token to git
- Set expiration if you're concerned about security
- Regenerate periodically for best practice

## Alternative: Using manage-secrets

If you have the manage-secrets script set up:

```bash
just manage-secrets
```

The script will prompt you for `authentik_api_token` if it's missing.

## Quick Reference

```bash
# Generate token
# https://auth.example.net/if/admin → User Icon → Settings → Tokens → Create

# Add to vault
ansible-vault edit ansible/inventory/secrets.yml --vault-password-file .vault_pass

# Test token
curl -k -H "Authorization: Bearer TOKEN" https://auth.example.net/api/v3/core/users/ | jq

# Verify in Mail Manager
just mail-manager
```
