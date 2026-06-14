# Homebrew formula for teacher-bot.
#
# teacher-bot is a tlda-compatible bot — it builds on tlda's @tlda/client and
# @tlda/bot packages and talks to a running tlda server. So it depends on tlda
# and finds it at the brew prefix (no hardcoded ~/work/tlda).
#
# Lives in a tap (e.g. davidahirshberg/homebrew-teacher-bot); copy to
# Formula/teacher-bot.rb there.
#
# Install:
#   brew tap qtm285/tlda            # tlda's tap (teacher-bot depends on tlda)
#   brew tap davidahirshberg/teacher-bot
#   brew install teacher-bot        # pulls tlda automatically
#
# To update after a new release:
#   1. Push a new vX.Y.Z tag to github.com/davidahirshberg/teacher-bot
#   2. Download the release tarball, compute sha256:
#      curl -sL https://github.com/davidahirshberg/teacher-bot/releases/download/vX.Y.Z/teacher-bot-vX.Y.Z.tar.gz | shasum -a 256
#   3. Update url + sha256 below
#
# NOTE: untested as a real install — written off tlda.rb. The two spots that
# need a test-install to confirm are flagged below (the @tlda/* resolution and
# TLDA_ROOT). Treat like tlda.rb's PLACEHOLDER_SHA256 until a `brew install`
# run validates it.

class TeacherBot < Formula
  desc "Drill bot that grades agent conduct against a real paper — a worked tlda-bot example"
  homepage "https://github.com/davidahirshberg/teacher-bot"
  url "https://github.com/davidahirshberg/teacher-bot/releases/download/v0.1.0/teacher-bot-v0.1.0.tar.gz"
  sha256 "PLACEHOLDER_SHA256"
  license "MIT"

  depends_on "node"
  depends_on "tlda"

  def install
    # teacher-bot imports @tlda/client + @tlda/bot. In a dev checkout these are
    # file:../tlda/packages/* (tlda cloned alongside); under brew, point them at
    # the brew-installed tlda's packages so npm resolves them.
    # FLAG: confirm tlda's formula installs packages/ under opt_libexec.
    tlda_pkgs = "#{Formula["tlda"].opt_libexec}/packages"
    inreplace "package.json", %r{file:\.\./tlda/packages/}, "file:#{tlda_pkgs}/"

    system "npm", "ci", "--omit=dev", "--ignore-scripts"
    libexec.install Dir["*"]

    # teacher resolves tlda's location from TLDA_ROOT (falls back to ~/work/tlda
    # in a dev checkout). Point it at the brew tlda. FLAG: confirm on a test run.
    %w[teacher-bot teacher].each do |cmd|
      (bin/cmd).write <<~SH
        #!/bin/bash
        export TLDA_ROOT="${TLDA_ROOT:-#{Formula["tlda"].opt_libexec}}"
        exec "#{Formula["node"].opt_bin}/node" "#{libexec}/#{cmd}.mjs" "$@"
      SH
      chmod 0755, bin/cmd
    end
  end

  def caveats
    <<~EOS
      teacher-bot needs a running tlda server and a fleet agent to drill.
      The bregman paper snapshot the math/writing drills pin to ships as a
      submodule — clone it with: git clone --recursive (or run after install:
      see the project README). Set TLDA_ROOT if your tlda isn't the brew one.
    EOS
  end

  test do
    assert_match "teach", shell_output("#{bin}/teacher-bot --help 2>&1", 0)
  end
end
