#!/usr/bin/env ruby
# Extract every map's embedded `tests { "input" -> "expected" }` vectors and
# run them through Ruby's interpreter, emitting JSON consumable by the TS
# runner (scripts/full-parity.ts).
#
# Run: ruby scripts/full-parity.rb > test/fixtures/full-parity.json
# Override the corpus location with MAPS_DIR=/path/to/maps (default: the
# sibling checkout at ../../maps next to this repo).
#
# Excludes rababa/secryst maps (require external services).
# Uses the LOCAL maps repo (not the installed gem) so Ruby runs against
# the same .isc sources the TS runner loads.

require "json"
require "interscript"

MAPS_REPO = ENV.fetch("MAPS_DIR", File.expand_path("../../maps", __dir__))
MAPS_DIR = File.join(MAPS_REPO, "maps")
LIBS_DIR = File.join(MAPS_REPO, "libs")

# Override Interscript's map search to prefer the local corpus over the gem.
original_locate = Interscript.method(:locate)
Interscript.define_singleton_method(:locate) do |name|
  %W[
    #{MAPS_DIR}/#{name}.isc
    #{LIBS_DIR}/#{name}.isc
    #{LIBS_DIR}/#{name}.iml
  ].each do |path|
    return path if File.exist?(path)
  end
  original_locate.call(name)
end

EXCLUDE = [/rababa/, /secryst/].freeze

samples = []
skipped = []

Dir.glob("*.isc", base: MAPS_DIR).sort.each do |f|
  system_code = f.sub(/\.isc\z/, "")
  next if EXCLUDE.any? { |re| re.match?(system_code) }

  tests =
    begin
      Interscript.parse(system_code).tests&.data || []
    rescue StandardError => e
      skipped << { system_code: system_code, input: "", error: "parse: #{e.message}" }
      []
    end
  next if tests.empty?

  tests.each do |input, expected, *_|
    begin
      actual = Interscript.transliterate(system_code, input)
      samples << {
        system_code: system_code,
        input: input,
        expected: expected,
        ruby_actual: actual
      }
    rescue StandardError => e
      skipped << { system_code: system_code, input: input, error: e.message }
    end
  end
end

puts JSON.pretty_generate(samples: samples, skipped: skipped)
warn "Generated #{samples.length} samples across #{samples.map { |s| s[:system_code] }.uniq.length} maps"
warn "Skipped #{skipped.length} cases"
