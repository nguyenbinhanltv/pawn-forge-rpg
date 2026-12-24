#!/bin/sh
# Checks and builds the game, puts the build on the branch `release`, and commits its hash to app.yaml.
# Argo CD then rolls it out to the k3s cluster behind pawn-forge.alandev.io.vn. Needs the cluster's
# kubeconfig, and argocd.yaml applied once:
#   GAME_KUBECONFIG=/path/to/kubeconfig.yaml sh deploy/release.sh
# Go back: git revert the "Deploy release" commit and push. Argo CD undoes a kubectl rollback.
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
kubectl -n argocd get application pawn-forge-rpg --request-timeout=10s >/dev/null ||
  fail "The cluster does not answer, or deploy/argocd.yaml has not been applied."
[ -z "$(git status --porcelain)" ] || fail "Commit your changes first, so the live game always matches a commit."
# Argo CD follows the default branch, so a release from anywhere else would never go live.
branch=$(git ls-remote --symref origin HEAD | sed -n 's#^ref: refs/heads/\(.*\)[[:space:]]HEAD$#\1#p')
[ "$(git branch --show-current)" = "$branch" ] || fail "Release from the default branch, $branch."
git fetch -q origin "$branch"
[ -z "$(git rev-list HEAD..FETCH_HEAD)" ] || fail "Pull first: GitHub has newer commits on $branch."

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

sed "s#\(pawn-forge-rpg/tar.gz/\).*#\1$release#" deploy/app.yaml >"$index/app.yaml"
cat "$index/app.yaml" >deploy/app.yaml
git diff --quiet || git commit -qm "Deploy release $(git rev-parse --short "$release")" deploy/app.yaml
git push -q origin "HEAD:refs/heads/$branch"

# Argo CD looks every few minutes. Ask it to look now, then wait until the cluster runs this build.
kubectl -n argocd annotate application pawn-forge-rpg argocd.argoproj.io/refresh=normal --overwrite >/dev/null
tries=0
until kubectl -n indie-game-libraries get deployment pawn-forge-rpg -o yaml 2>/dev/null | grep -q "tar.gz/$release"; do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || fail "Argo CD has not picked up release $release. Look at the pawn-forge-rpg application."
  sleep 5
done
kubectl -n indie-game-libraries rollout status deployment/pawn-forge-rpg --timeout=180s
curl -fsS --max-time 15 "https://$HOST/" | grep -q "$(basename dist/assets/index-*.js)" ||
  fail "The pod runs release $release, but https://$HOST does not show it yet. Is the name in the DNS?"
echo "Live: https://$HOST/ (release $release)"
