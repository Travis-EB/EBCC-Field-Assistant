#!/usr/bin/env bash
# One-time setup of the CEO Dashboard's nightly update, for Azure Cloud Shell (Bash).
#
# It creates, in a resource group of its own:
#   * a function app (Flex Consumption, Node 22) that runs once a night,
#   * a NAT gateway with ONE static public address, so everything the function sends
#     leaves from that address (the address Trimble adds to the Vista allow-list),
#   * the small network and storage account those need,
#   * permission for the function to write the figures into the app's database, and
#   * an identity GitHub uses to put the code on the function app (no password is stored).
# What costs money: the NAT gateway and its address run all month whether or not the
# function does. Check Azure's pricing page for the current rates before you say yes.
#
# It stores no login and no password. The Vista login is typed into the function app's
# settings by hand afterwards (README.md, step 4).
# It can be run again: anything already there is left as it is.
set -euo pipefail

RG="${RG:-ebcc-dashboard-nightly}"                 # the new resource group
REPO="${REPO:-Travis-EB/EBCC-Field-Assistant}"     # the GitHub repository that deploys the code
BRANCH="${BRANCH:-main}"
LOC="${LOC:-}"                                     # an Azure region; default: where the app's database is
COSMOS_NAME="${COSMOS_NAME:-}"                     # the app's Cosmos DB account; found by itself when there is only one
COSMOS_RG="${COSMOS_RG:-}"

say() { printf '\n== %s\n' "$*"; }

SUB_ID="$(az account show --query id -o tsv)"
TENANT_ID="$(az account show --query tenantId -o tsv)"
say "Subscription: $(az account show --query name -o tsv) ($SUB_ID)"

# ---- the app's database ----
if [ -z "$COSMOS_NAME" ]; then
  COUNT="$(az cosmosdb list --query 'length(@)' -o tsv)"
  if [ "$COUNT" != "1" ]; then
    echo "Found $COUNT Cosmos DB accounts. Run again naming the app's one:  COSMOS_NAME=<name> COSMOS_RG=<its resource group> bash azure-setup.sh"
    az cosmosdb list --query '[].{name:name, resourceGroup:resourceGroup}' -o table
    exit 1
  fi
  COSMOS_NAME="$(az cosmosdb list --query '[0].name' -o tsv)"
  COSMOS_RG="$(az cosmosdb list --query '[0].resourceGroup' -o tsv)"
fi
COSMOS_ID="$(az cosmosdb show -n "$COSMOS_NAME" -g "$COSMOS_RG" --query id -o tsv)"
COSMOS_ENDPOINT="$(az cosmosdb show -n "$COSMOS_NAME" -g "$COSMOS_RG" --query documentEndpoint -o tsv)"
say "The app's database: $COSMOS_NAME (resource group $COSMOS_RG)"

# ---- where ----
if [ -z "$LOC" ]; then
  WHERE="$(az cosmosdb show -n "$COSMOS_NAME" -g "$COSMOS_RG" --query 'locations[0].locationName' -o tsv)"
  LOC="$(az account list-locations --query "[?displayName=='$WHERE'].name | [0]" -o tsv)"
fi
if [ -z "$(az functionapp list-flexconsumption-locations --query "[?name=='$LOC'].name | [0]" -o tsv)" ]; then
  echo "Flex Consumption function apps are not offered in '$LOC'. Run again with a nearby region that is, for example:  LOC=southcentralus bash azure-setup.sh"
  az functionapp list-flexconsumption-locations --query "sort_by(@, &name)[].{Region:name}" -o table
  exit 1
fi
say "Region: $LOC"

SUFFIX="$(echo -n "$SUB_ID$RG" | sha1sum | cut -c1-6)"   # names that have to be unique across Azure
APP="${APP:-ebcc-dash-nightly-$SUFFIX}"
STORAGE="ebccdash$SUFFIX"
VNET="ebcc-dash-vnet"; SUBNET="functions"; PIP="ebcc-dash-out-ip"; NAT="ebcc-dash-nat"; DEPLOYER="ebcc-dash-deploy"

cat <<MSG

This will create, in resource group "$RG" ($LOC):
  function app      $APP
  storage account   $STORAGE
  network           $VNET, with a NAT gateway ($NAT) and one static address ($PIP)
  deploy identity   $DEPLOYER   (for GitHub repository $REPO, branch $BRANCH)
and let the function app write to the database "$COSMOS_NAME".
The NAT gateway and its address are billed every hour from now on.

MSG
read -r -p "Type yes to go ahead: " GO
[ "$GO" = "yes" ] || { echo "Nothing was created."; exit 1; }

say "Resource providers (the first time can take a few minutes)"
for NS in Microsoft.App Microsoft.Web Microsoft.Network Microsoft.Storage Microsoft.ManagedIdentity; do
  az provider register --namespace "$NS" --wait >/dev/null
done

say "Resource group"
az group create -n "$RG" -l "$LOC" -o none

say "Network, with the subnet handed to the function app"
az network vnet create -g "$RG" -n "$VNET" -l "$LOC" --address-prefixes 10.90.0.0/24 --subnet-name "$SUBNET" --subnet-prefixes 10.90.0.0/27 -o none
az network vnet subnet update -g "$RG" --vnet-name "$VNET" -n "$SUBNET" --delegations Microsoft.App/environments -o none

say "The one static address, and the NAT gateway that uses it"
az network public-ip create -g "$RG" -n "$PIP" -l "$LOC" --sku Standard --allocation-method Static --version IPv4 -o none
az network nat gateway create -g "$RG" -n "$NAT" -l "$LOC" --public-ip-addresses "$PIP" --idle-timeout 4 -o none
az network vnet subnet update -g "$RG" --vnet-name "$VNET" -n "$SUBNET" --nat-gateway "$NAT" -o none
OUT_IP="$(az network public-ip show -g "$RG" -n "$PIP" --query ipAddress -o tsv)"

say "Storage account"
az storage account create -g "$RG" -n "$STORAGE" -l "$LOC" --sku Standard_LRS --kind StorageV2 --allow-blob-public-access false --min-tls-version TLS1_2 -o none

say "Function app"
VNET_ID="$(az network vnet show -g "$RG" -n "$VNET" --query id -o tsv)"
if ! az functionapp show -g "$RG" -n "$APP" -o none 2>/dev/null; then
  az functionapp create -g "$RG" -n "$APP" --storage-account "$STORAGE" --flexconsumption-location "$LOC" \
    --runtime node --runtime-version 22 --vnet "$VNET_ID" --subnet "$SUBNET" -o none
fi
APP_ID="$(az functionapp show -g "$RG" -n "$APP" --query id -o tsv)"
PRINCIPAL="$(az functionapp identity assign -g "$RG" -n "$APP" --query principalId -o tsv)"

say "Let the function app write the figures into the app's database"
ROLE="$COSMOS_ID/sqlRoleDefinitions/00000000-0000-0000-0000-000000000002"   # Cosmos DB Built-in Data Contributor
if [ -z "$(az cosmosdb sql role assignment list -a "$COSMOS_NAME" -g "$COSMOS_RG" --query "[?principalId=='$PRINCIPAL'].id | [0]" -o tsv)" ]; then
  az cosmosdb sql role assignment create -a "$COSMOS_NAME" -g "$COSMOS_RG" --role-definition-id "$ROLE" --principal-id "$PRINCIPAL" --scope "$COSMOS_ID" -o none
fi
az functionapp config appsettings set -g "$RG" -n "$APP" --settings "COSMOS_ENDPOINT=$COSMOS_ENDPOINT" "VISTA_SQL_DATABASE=Viewpoint" -o none

say "The identity GitHub deploys with (no secret is stored anywhere)"
az identity create -g "$RG" -n "$DEPLOYER" -l "$LOC" -o none
DEPLOY_CLIENT="$(az identity show -g "$RG" -n "$DEPLOYER" --query clientId -o tsv)"
DEPLOY_PRINCIPAL="$(az identity show -g "$RG" -n "$DEPLOYER" --query principalId -o tsv)"
az role assignment create --assignee-object-id "$DEPLOY_PRINCIPAL" --assignee-principal-type ServicePrincipal --role "Website Contributor" --scope "$APP_ID" -o none
az identity federated-credential create --identity-name "$DEPLOYER" -g "$RG" --name github-deploy \
  --issuer https://token.actions.githubusercontent.com --subject "repo:$REPO:ref:refs/heads/$BRANCH" --audiences api://AzureADTokenExchange -o none

cat <<MSG

==================== DONE ====================
1) Send this address to Trimble / Viewpoint support for the Vista allow-list
   ("TLS Database Endpoint IP whitelist"):

      $OUT_IP

2) Give these four values to whoever sets up the deployment (they are names and
   ids, not passwords):

      NIGHTLY_APP_NAME       $APP
      AZURE_CLIENT_ID        $DEPLOY_CLIENT
      AZURE_TENANT_ID        $TENANT_ID
      AZURE_SUBSCRIPTION_ID  $SUB_ID

3) In the Azure portal open the function app "$APP" > Settings > Environment
   variables, and add the Vista login yourself:
      VISTA_SQL_HOST   VISTA_SQL_PORT   VISTA_SQL_USER   VISTA_SQL_PASSWORD
==============================================
MSG
