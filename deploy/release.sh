#!/bin/sh
# Checks and builds the game, puts the build on the branch `release`, and rolls it out to the k3s cluster
# behind pawn-forge.alandev.io.vn. Needs the cluster's kubeconfig:
#   GAME_KUBECONFIG=/path/to/kubeconfig.yaml sh deploy/release.sh
# Go back: kubectl -n indie-game-libraries rollout undo deployment/pawn-forge-rpg
set -e
cd "$(dirname "$0")/.."
HOST=pawn-forge.alandev.io.vn
fail() {
  echo "$1" >&2
  exit 1
}
# Never the kubectl default: other clusters live there.
[ -s "$GAME_KUBECONFIG" ] || fail "Say where the cluster's kubeconfig is in GAME_KUBECONFIG."
export KUBECONFIG="$GAME_KUBECONFIG"
kubectl get namespace indie-game-libraries --request-timeout=10s >/dev/null || fail "The cluster does not answer."
[ -z "$(git status --porcelain)" ] || fail "Commit your changes first, so the live game always matches a commit."

pnpm typecheck
pnpm test
pnpm build

# Commit dist to the release branch, without touching the working folder.
git fetch -q origin
parent=$(git ls-remote origin refs/heads/release | cut -f1)
[ -z "$parent" ] || git fetch -q origin "$parent"
index=$(mktemp -d)
trap 'rm -rf "$index"' EXIT
git_dir=$(git rev-parse --absolute-git-dir)
(cd dist && GIT_INDEX_FILE="$index/index" git --git-dir="$git_dir" --work-tree=. add -A -f .)
tree=$(GIT_INDEX_FILE="$index/index" git write-tree)
if [ -n "$parent" ] && [ "$tree" = "$(git rev-parse "$parent^{tree}")" ]; then
  release=$parent
else
  release=$(git commit-tree "$tree" ${parent:+-p "$parent"} -m "Release $(git rev-parse --short HEAD)")
  git push -q origin "$release:refs/heads/release"
fi

kubectl kustomize deploy | sed "s/RELEASE/$release/" | kubectl apply -f -
kubectl -n indie-game-libraries rollout status deployment/pawn-forge-rpg --timeout=180s
curl -fsS --max-time 15 "https://$HOST/" | grep -q "$(basename dist/assets/index-*.js)" ||
  fail "The pod runs release $release, but https://$HOST does not show it yet. Is the name in the DNS?"
echo "Live: https://$HOST/ (release $release)"
