#include "vsp_state.h"
#include "plugin_ids.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <iomanip>
#include <map>
#include <sstream>

namespace VocaStudio {

namespace {

inline double clampDouble(double v, double lo, double hi) {
  if (!std::isfinite(v)) return lo;
  return std::max(lo, std::min(hi, v));
}

inline int clampInt(int v, int lo, int hi) {
  return std::max(lo, std::min(hi, v));
}

void appendU32LE(std::vector<uint8_t>& buf, uint32_t v) {
  buf.push_back(static_cast<uint8_t>(v & 0xFF));
  buf.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
  buf.push_back(static_cast<uint8_t>((v >> 16) & 0xFF));
  buf.push_back(static_cast<uint8_t>((v >> 24) & 0xFF));
}

void appendI64LE(std::vector<uint8_t>& buf, int64_t v) {
  uint64_t u = static_cast<uint64_t>(v);
  for (int i = 0; i < 8; ++i) {
    buf.push_back(static_cast<uint8_t>((u >> (i * 8)) & 0xFF));
  }
}

uint32_t readU32LE(const uint8_t* p) {
  return static_cast<uint32_t>(p[0]) |
         (static_cast<uint32_t>(p[1]) << 8) |
         (static_cast<uint32_t>(p[2]) << 16) |
         (static_cast<uint32_t>(p[3]) << 24);
}

int64_t readI64LE(const uint8_t* p) {
  uint64_t u = 0;
  for (int i = 0; i < 8; ++i) {
    u |= (static_cast<uint64_t>(p[i]) << (i * 8));
  }
  return static_cast<int64_t>(u);
}

std::string jsonEscape(const std::string& input) {
  std::ostringstream oss;
  for (unsigned char c : input) {
    switch (c) {
      case '"': oss << "\\\""; break;
      case '\\': oss << "\\\\"; break;
      case '\b': oss << "\\b"; break;
      case '\f': oss << "\\f"; break;
      case '\n': oss << "\\n"; break;
      case '\r': oss << "\\r"; break;
      case '\t': oss << "\\t"; break;
      default:
        if (c < 0x20) {
          oss << "\\u" << std::hex << std::setw(4) << std::setfill('0')
              << static_cast<int>(c) << std::dec;
        } else {
          oss << static_cast<char>(c);
        }
        break;
    }
  }
  return oss.str();
}

// Minimal, strict, depth-bounded JSON AST for safe parsing of untrusted state files.
struct JsonValue {
  enum class Type { Null, Bool, Number, String, Array, Object };
  Type type = Type::Null;
  bool boolVal = false;
  double numVal = 0.0;
  std::string strVal;
  std::vector<JsonValue> arrVal;
  std::map<std::string, JsonValue> objVal;

  const JsonValue* get(const std::string& key) const {
    if (type != Type::Object) return nullptr;
    auto it = objVal.find(key);
    return it == objVal.end() ? nullptr : &it->second;
  }

  std::string asString(const std::string& fallback = "") const {
    return type == Type::String ? strVal : fallback;
  }

  double asNumber(double fallback = 0.0) const {
    return type == Type::Number && std::isfinite(numVal) ? numVal : fallback;
  }

  bool asBool(bool fallback = false) const {
    return type == Type::Bool ? boolVal : fallback;
  }
};

class JsonParser {
 public:
  explicit JsonParser(const std::string& src) : src_(src) {}

  bool parse(JsonValue& out, std::string* error) {
    skipWs();
    if (!parseValue(out, 0)) {
      if (error) *error = error_;
      return false;
    }
    skipWs();
    if (pos_ != src_.size()) {
      if (error) *error = "Unexpected trailing characters in JSON.";
      return false;
    }
    return true;
  }

 private:
  static constexpr int kMaxDepth = 32;
  static constexpr size_t kMaxNodes = 250000;

  const std::string& src_;
  size_t pos_ = 0;
  size_t nodes_ = 0;
  std::string error_;

  void skipWs() {
    while (pos_ < src_.size()) {
      char c = src_[pos_];
      if (c == ' ' || c == '\t' || c == '\r' || c == '\n') {
        ++pos_;
      } else {
        break;
      }
    }
  }

  bool fail(const std::string& msg) {
    if (error_.empty()) error_ = msg;
    return false;
  }

  bool parseValue(JsonValue& out, int depth) {
    if (depth > kMaxDepth) return fail("JSON nesting depth exceeded.");
    if (++nodes_ > kMaxNodes) return fail("JSON node limit exceeded.");
    skipWs();
    if (pos_ >= src_.size()) return fail("Unexpected end of JSON.");
    char c = src_[pos_];
    if (c == '{') return parseObject(out, depth + 1);
    if (c == '[') return parseArray(out, depth + 1);
    if (c == '"') {
      out.type = JsonValue::Type::String;
      return parseString(out.strVal);
    }
    if (c == 't' && src_.compare(pos_, 4, "true") == 0) {
      out.type = JsonValue::Type::Bool;
      out.boolVal = true;
      pos_ += 4;
      return true;
    }
    if (c == 'f' && src_.compare(pos_, 5, "false") == 0) {
      out.type = JsonValue::Type::Bool;
      out.boolVal = false;
      pos_ += 5;
      return true;
    }
    if (c == 'n' && src_.compare(pos_, 4, "null") == 0) {
      out.type = JsonValue::Type::Null;
      pos_ += 4;
      return true;
    }
    if (c == '-' || (c >= '0' && c <= '9')) {
      return parseNumber(out);
    }
    return fail("Unexpected token in JSON.");
  }

  bool parseObject(JsonValue& out, int depth) {
    out.type = JsonValue::Type::Object;
    ++pos_; // '{'
    skipWs();
    if (pos_ < src_.size() && src_[pos_] == '}') {
      ++pos_;
      return true;
    }
    while (pos_ < src_.size()) {
      skipWs();
      if (pos_ >= src_.size() || src_[pos_] != '"') {
        return fail("Expected string key in JSON object.");
      }
      std::string key;
      if (!parseString(key)) return false;
      skipWs();
      if (pos_ >= src_.size() || src_[pos_] != ':') {
        return fail("Expected ':' after JSON object key.");
      }
      ++pos_;
      JsonValue val;
      if (!parseValue(val, depth)) return false;
      out.objVal[std::move(key)] = std::move(val);
      skipWs();
      if (pos_ >= src_.size()) return fail("Unterminated JSON object.");
      if (src_[pos_] == '}') {
        ++pos_;
        return true;
      }
      if (src_[pos_] != ',') return fail("Expected ',' or '}' in JSON object.");
      ++pos_;
    }
    return fail("Unterminated JSON object.");
  }

  bool parseArray(JsonValue& out, int depth) {
    out.type = JsonValue::Type::Array;
    ++pos_; // '['
    skipWs();
    if (pos_ < src_.size() && src_[pos_] == ']') {
      ++pos_;
      return true;
    }
    while (pos_ < src_.size()) {
      JsonValue elem;
      if (!parseValue(elem, depth)) return false;
      out.arrVal.push_back(std::move(elem));
      skipWs();
      if (pos_ >= src_.size()) return fail("Unterminated JSON array.");
      if (src_[pos_] == ']') {
        ++pos_;
        return true;
      }
      if (src_[pos_] != ',') return fail("Expected ',' or ']' in JSON array.");
      ++pos_;
    }
    return fail("Unterminated JSON array.");
  }

  static bool hexDigit(char c, uint32_t& out) {
    if (c >= '0' && c <= '9') { out = static_cast<uint32_t>(c - '0'); return true; }
    if (c >= 'a' && c <= 'f') { out = static_cast<uint32_t>(10 + (c - 'a')); return true; }
    if (c >= 'A' && c <= 'F') { out = static_cast<uint32_t>(10 + (c - 'A')); return true; }
    return false;
  }

  bool parseHex4(uint32_t& out) {
    if (pos_ + 4 > src_.size()) return false;
    out = 0;
    for (int i = 0; i < 4; ++i) {
      uint32_t d = 0;
      if (!hexDigit(src_[pos_ + i], d)) return false;
      out = (out << 4) | d;
    }
    pos_ += 4;
    return true;
  }

  static void appendUtf8(std::string& s, uint32_t cp) {
    if (cp <= 0x7F) {
      s.push_back(static_cast<char>(cp));
    } else if (cp <= 0x7FF) {
      s.push_back(static_cast<char>(0xC0 | (cp >> 6)));
      s.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp <= 0xFFFF) {
      s.push_back(static_cast<char>(0xE0 | (cp >> 12)));
      s.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
      s.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp <= 0x10FFFF) {
      s.push_back(static_cast<char>(0xF0 | (cp >> 18)));
      s.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
      s.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
      s.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    }
  }

  bool parseString(std::string& out) {
    ++pos_; // opening '"'
    out.clear();
    while (pos_ < src_.size()) {
      char c = src_[pos_++];
      if (c == '"') return true;
      if (c == '\\') {
        if (pos_ >= src_.size()) return fail("Unterminated escape sequence.");
        char esc = src_[pos_++];
        switch (esc) {
          case '"': out.push_back('"'); break;
          case '\\': out.push_back('\\'); break;
          case '/': out.push_back('/'); break;
          case 'b': out.push_back('\b'); break;
          case 'f': out.push_back('\f'); break;
          case 'n': out.push_back('\n'); break;
          case 'r': out.push_back('\r'); break;
          case 't': out.push_back('\t'); break;
          case 'u': {
            uint32_t cp = 0;
            if (!parseHex4(cp)) return fail("Invalid \\u escape.");
            if (cp >= 0xD800 && cp <= 0xDBFF) {
              if (pos_ + 2 <= src_.size() && src_[pos_] == '\\' && src_[pos_ + 1] == 'u') {
                pos_ += 2;
                uint32_t low = 0;
                if (!parseHex4(low) || low < 0xDC00 || low > 0xDFFF) {
                  return fail("Invalid UTF-16 surrogate pair.");
                }
                cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
              } else {
                return fail("Unpaired UTF-16 high surrogate.");
              }
            }
            appendUtf8(out, cp);
            break;
          }
          default:
            return fail("Invalid escape character.");
        }
      } else {
        out.push_back(c);
      }
    }
    return fail("Unterminated JSON string.");
  }

  bool parseNumber(JsonValue& out) {
    const char* start = src_.c_str() + pos_;
    char* end = nullptr;
    double val = std::strtod(start, &end);
    if (end == start || !std::isfinite(val)) {
      return fail("Invalid number in JSON.");
    }
    pos_ = static_cast<size_t>(end - src_.c_str());
    out.type = JsonValue::Type::Number;
    out.numVal = val;
    return true;
  }
};

} // namespace

double VspArrangement::beatsPerBar() const {
  if (timeSignature == "3/4") return 3.0;
  if (timeSignature == "6/8") return 3.0;
  return 4.0;
}

double VspArrangement::totalBeats() const {
  double maxBeat = 0.0;
  for (const auto& n : notes) {
    if (n.startBeat + n.durationBeats > maxBeat) {
      maxBeat = n.startBeat + n.durationBeats;
    }
  }
  return maxBeat;
}

double VspArrangement::loopLengthBeats() const {
  const double bpb = beatsPerBar();
  const double paramLoop = static_cast<double>(clampInt(params.loopBars, 1, 64)) * bpb;
  const double contentBeats = totalBeats();
  if (contentBeats <= 0.0) return std::max(bpb, paramLoop);
  const double snappedContent = std::ceil(contentBeats / bpb) * bpb;
  return std::max(bpb, std::max(snappedContent, paramLoop));
}

bool parseVspArrangementJson(const std::string& json,
                             VspArrangement& out, std::string* error) {
  if (json.size() > kMaxVspJsonBytes) {
    if (error) *error = "Arrangement payload exceeds 8 MB safety limit.";
    return false;
  }
  JsonValue root;
  JsonParser parser(json);
  if (!parser.parse(root, error)) return false;
  if (root.type != JsonValue::Type::Object) {
    if (error) *error = "Arrangement JSON root must be an object.";
    return false;
  }

  // Unwrap full .vsp envelope if present ({ format: "vocastudio-project", project: {...} })
  const JsonValue* src = &root;
  if (const auto* fmt = root.get("format");
      fmt && fmt->asString() == "vocastudio-project") {
    if (const auto* proj = root.get("project");
        proj && proj->type == JsonValue::Type::Object) {
      src = proj;
    }
  }

  VspArrangement parsed;
  if (const auto* v = src->get("title")) parsed.title = v->asString("Untitled Arrangement");
  if (const auto* v = src->get("bpm")) parsed.bpm = clampDouble(v->asNumber(120.0), kMinBpm, kMaxBpm);
  if (const auto* v = src->get("timeSignature")) parsed.timeSignature = v->asString("4/4");
  if (const auto* v = src->get("musicalKey")) parsed.musicalKey = v->asString("C Major");
  if (const auto* v = src->get("engine")) parsed.engine = v->asString("synthesizer-v");
  if (const auto* v = src->get("voicebankName")) parsed.voicebankName = v->asString("");

  if (const auto* notesArr = src->get("notes");
      notesArr && notesArr->type == JsonValue::Type::Array) {
    parsed.notes.reserve(std::min<size_t>(notesArr->arrVal.size(), 16384));
    for (const auto& item : notesArr->arrVal) {
      if (parsed.notes.size() >= 16384) break;
      if (item.type != JsonValue::Type::Object) continue;
      VspNote n;
      if (const auto* v = item.get("lyric")) n.lyric = v->asString("");
      if (const auto* v = item.get("phoneme")) n.phoneme = v->asString("");
      if (const auto* v = item.get("language")) n.language = v->asString("en");
      if (const auto* v = item.get("startBeat")) n.startBeat = clampDouble(v->asNumber(0.0), 0.0, 4096.0);
      if (const auto* v = item.get("durationBeats")) n.durationBeats = clampDouble(v->asNumber(0.5), 0.02, 128.0);
      if (const auto* v = item.get("midiPitch")) n.midiPitch = clampInt(static_cast<int>(std::llround(v->asNumber(60.0))), 0, 127);
      if (const auto* v = item.get("velocity")) n.velocity = clampInt(static_cast<int>(std::llround(v->asNumber(96.0))), 1, 127);
      if (const auto* v = item.get("isBreath")) n.isBreath = v->asBool(false);

      if (const auto* vibObj = item.get("vibrato");
          vibObj && vibObj->type == JsonValue::Type::Object) {
        if (const auto* v = vibObj->get("depthCents")) n.vibratoDepthCents = clampDouble(v->asNumber(20.0), 0.0, 150.0);
        if (const auto* v = vibObj->get("rateHz")) n.vibratoRateHz = clampDouble(v->asNumber(5.5), 1.0, 12.0);
        if (const auto* v = vibObj->get("onsetRatio")) n.vibratoOnsetRatio = clampDouble(v->asNumber(0.4), 0.0, 1.0);
      } else {
        if (const auto* v = item.get("vibratoDepthCents")) n.vibratoDepthCents = clampDouble(v->asNumber(20.0), 0.0, 150.0);
        if (const auto* v = item.get("vibratoRateHz")) n.vibratoRateHz = clampDouble(v->asNumber(5.5), 1.0, 12.0);
        if (const auto* v = item.get("vibratoOnsetRatio")) n.vibratoOnsetRatio = clampDouble(v->asNumber(0.4), 0.0, 1.0);
      }
      parsed.notes.push_back(std::move(n));
    }
    std::stable_sort(parsed.notes.begin(), parsed.notes.end(),
                     [](const VspNote& a, const VspNote& b) {
                       return a.startBeat < b.startBeat;
                     });
  }

  if (const auto* lanesArr = src->get("lanes");
      lanesArr && lanesArr->type == JsonValue::Type::Array) {
    for (const auto& laneItem : lanesArr->arrVal) {
      if (parsed.lanes.size() >= 64) break;
      if (laneItem.type != JsonValue::Type::Object) continue;
      VspLane lane;
      if (const auto* v = laneItem.get("paramKey")) lane.paramKey = v->asString("");
      if (lane.paramKey.empty()) continue;
      if (const auto* pts = laneItem.get("points");
          pts && pts->type == JsonValue::Type::Array) {
        for (const auto& pt : pts->arrVal) {
          if (lane.points.size() >= 8192) break;
          if (pt.type != JsonValue::Type::Object) continue;
          VspLanePoint p;
          if (const auto* v = pt.get("beat")) p.beat = clampDouble(v->asNumber(0.0), 0.0, 4096.0);
          if (const auto* v = pt.get("value")) p.value = clampDouble(v->asNumber(0.0), -1000.0, 1000.0);
          lane.points.push_back(p);
        }
      }
      parsed.lanes.push_back(std::move(lane));
    }
  }

  if (const auto* pObj = src->get("params");
      pObj && pObj->type == JsonValue::Type::Object) {
    if (const auto* v = pObj->get("previewAudioEnabled")) parsed.params.previewAudioEnabled = v->asBool(true);
    if (const auto* v = pObj->get("masterGain")) parsed.params.masterGain = clampDouble(v->asNumber(0.65), 0.0, 1.0);
    if (const auto* v = pObj->get("transposeSemitones")) parsed.params.transposeSemitones = clampDouble(v->asNumber(0.0), -24.0, 24.0);
    if (const auto* v = pObj->get("tension")) parsed.params.tension = clampDouble(v->asNumber(0.0), -100.0, 100.0);
    if (const auto* v = pObj->get("breathiness")) parsed.params.breathiness = clampDouble(v->asNumber(0.0), -100.0, 100.0);
    if (const auto* v = pObj->get("mouthOpening")) parsed.params.mouthOpening = clampDouble(v->asNumber(0.0), -100.0, 100.0);
    if (const auto* v = pObj->get("vibratoDepth")) parsed.params.vibratoDepth = clampDouble(v->asNumber(100.0), 0.0, 200.0);
    if (const auto* v = pObj->get("tempoSync")) parsed.params.tempoSync = v->asBool(true);
    if (const auto* v = pObj->get("internalBpm")) parsed.params.internalBpm = clampDouble(v->asNumber(parsed.bpm), kMinBpm, kMaxBpm);
    if (const auto* v = pObj->get("loopArrangement")) parsed.params.loopArrangement = v->asBool(true);
    if (const auto* v = pObj->get("loopBars")) parsed.params.loopBars = clampInt(static_cast<int>(std::llround(v->asNumber(4.0))), 1, 64);
  } else {
    parsed.params.internalBpm = parsed.bpm;
    const double bpb = parsed.beatsPerBar();
    parsed.params.loopBars = clampInt(
        static_cast<int>(std::ceil(std::max(bpb, parsed.totalBeats()) / bpb)), 1, 64);
  }

  out = std::move(parsed);
  return true;
}

std::string serializeVspArrangementJson(const VspArrangement& a) {
  std::ostringstream o;
  o << std::setprecision(6);
  o << "{\"format\":\"vocastudio-vst3-state\",\"version\":1"
    << ",\"title\":\"" << jsonEscape(a.title) << "\""
    << ",\"bpm\":" << clampDouble(a.bpm, kMinBpm, kMaxBpm)
    << ",\"timeSignature\":\"" << jsonEscape(a.timeSignature) << "\""
    << ",\"musicalKey\":\"" << jsonEscape(a.musicalKey) << "\""
    << ",\"engine\":\"" << jsonEscape(a.engine) << "\""
    << ",\"voicebankName\":\"" << jsonEscape(a.voicebankName) << "\""
    << ",\"notes\":[";
  for (size_t i = 0; i < a.notes.size(); ++i) {
    const auto& n = a.notes[i];
    if (i > 0) o << ",";
    o << "{\"lyric\":\"" << jsonEscape(n.lyric) << "\""
      << ",\"phoneme\":\"" << jsonEscape(n.phoneme) << "\""
      << ",\"language\":\"" << jsonEscape(n.language) << "\""
      << ",\"startBeat\":" << n.startBeat
      << ",\"durationBeats\":" << n.durationBeats
      << ",\"midiPitch\":" << n.midiPitch
      << ",\"velocity\":" << n.velocity
      << ",\"isBreath\":" << (n.isBreath ? "true" : "false")
      << ",\"vibratoDepthCents\":" << n.vibratoDepthCents
      << ",\"vibratoRateHz\":" << n.vibratoRateHz
      << ",\"vibratoOnsetRatio\":" << n.vibratoOnsetRatio
      << "}";
  }
  o << "],\"lanes\":[";
  for (size_t i = 0; i < a.lanes.size(); ++i) {
    const auto& lane = a.lanes[i];
    if (i > 0) o << ",";
    o << "{\"paramKey\":\"" << jsonEscape(lane.paramKey) << "\",\"points\":[";
    for (size_t j = 0; j < lane.points.size(); ++j) {
      if (j > 0) o << ",";
      o << "{\"beat\":" << lane.points[j].beat
        << ",\"value\":" << lane.points[j].value << "}";
    }
    o << "]}";
  }
  o << "],\"params\":{"
    << "\"previewAudioEnabled\":" << (a.params.previewAudioEnabled ? "true" : "false")
    << ",\"masterGain\":" << a.params.masterGain
    << ",\"transposeSemitones\":" << a.params.transposeSemitones
    << ",\"tension\":" << a.params.tension
    << ",\"breathiness\":" << a.params.breathiness
    << ",\"mouthOpening\":" << a.params.mouthOpening
    << ",\"vibratoDepth\":" << a.params.vibratoDepth
    << ",\"tempoSync\":" << (a.params.tempoSync ? "true" : "false")
    << ",\"internalBpm\":" << a.params.internalBpm
    << ",\"loopArrangement\":" << (a.params.loopArrangement ? "true" : "false")
    << ",\"loopBars\":" << a.params.loopBars
    << "}}";
  return o.str();
}

std::vector<uint8_t> serializeVspStateChunk(const VspArrangement& arrangement) {
  const std::string json = serializeVspArrangementJson(arrangement);
  std::vector<uint8_t> buf;
  buf.reserve(12 + json.size());
  appendU32LE(buf, kVspStateMagic);
  appendU32LE(buf, kVspStateVersion);
  appendU32LE(buf, static_cast<uint32_t>(json.size()));
  buf.insert(buf.end(), json.begin(), json.end());
  return buf;
}

bool deserializeVspStateChunk(const uint8_t* data, size_t size,
                              VspArrangement& out, std::string* error) {
  if (!data || size < 12) {
    if (error) *error = "VSP1 state chunk is truncated.";
    return false;
  }
  const uint32_t magic = readU32LE(data);
  const uint32_t version = readU32LE(data + 4);
  const uint32_t jsonLen = readU32LE(data + 8);
  if (magic != kVspStateMagic) {
    if (error) *error = "Invalid VSP1 state magic header.";
    return false;
  }
  if (version != kVspStateVersion) {
    if (error) *error = "Unsupported VSP1 state version.";
    return false;
  }
  if (jsonLen > kMaxVspJsonBytes || static_cast<size_t>(jsonLen) > size - 12) {
    if (error) *error = "VSP1 state payload length out of bounds.";
    return false;
  }
  std::string json(reinterpret_cast<const char*>(data + 12), jsonLen);
  return parseVspArrangementJson(json, out, error);
}

std::vector<uint8_t> buildVstPresetBytes(const VspArrangement& arrangement) {
  const auto compChunk = serializeVspStateChunk(arrangement);
  constexpr int64_t kHeaderSize = 48;
  const int64_t listOffset = kHeaderSize + static_cast<int64_t>(compChunk.size());

  std::vector<uint8_t> out;
  out.reserve(static_cast<size_t>(listOffset) + 28);

  // Header: 'VST3' + int32 version(1) + 32-byte ASCII class ID + int64 listOffset
  out.insert(out.end(), {'V', 'S', 'T', '3'});
  appendU32LE(out, 1);
  out.insert(out.end(), kProcessorClassIdHex, kProcessorClassIdHex + 32);
  appendI64LE(out, listOffset);

  // Comp chunk payload
  out.insert(out.end(), compChunk.begin(), compChunk.end());

  // LIST table
  out.insert(out.end(), {'L', 'I', 'S', 'T'});
  appendU32LE(out, 1);
  out.insert(out.end(), {'C', 'o', 'm', 'p'});
  appendI64LE(out, kHeaderSize);
  appendI64LE(out, static_cast<int64_t>(compChunk.size()));

  return out;
}

bool parseVstPresetBytes(const uint8_t* data, size_t size,
                         VspArrangement& out, std::string* error) {
  if (!data || size < 48 + 8) {
    if (error) *error = "File is too small to be a valid .vstpreset.";
    return false;
  }
  if (std::memcmp(data, "VST3", 4) != 0) {
    if (error) *error = "Missing VST3 preset header magic.";
    return false;
  }
  const uint32_t presetVersion = readU32LE(data + 4);
  if (presetVersion != 1) {
    if (error) *error = "Unsupported .vstpreset format version.";
    return false;
  }
  if (std::memcmp(data + 8, kProcessorClassIdHex, 32) != 0) {
    if (error) *error = "Preset belongs to a different VST3 plugin Class ID.";
    return false;
  }
  const int64_t listOffset = readI64LE(data + 40);
  if (listOffset < 48 || static_cast<size_t>(listOffset) + 8 > size) {
    if (error) *error = "Invalid .vstpreset chunk list offset.";
    return false;
  }
  const uint8_t* listPtr = data + static_cast<size_t>(listOffset);
  if (std::memcmp(listPtr, "LIST", 4) != 0) {
    if (error) *error = "Missing LIST chunk table in .vstpreset.";
    return false;
  }
  const uint32_t entryCount = readU32LE(listPtr + 4);
  const size_t remaining = size - static_cast<size_t>(listOffset) - 8;
  if (entryCount > 64 || static_cast<size_t>(entryCount) * 20 > remaining) {
    if (error) *error = "Corrupted .vstpreset chunk table.";
    return false;
  }
  for (uint32_t i = 0; i < entryCount; ++i) {
    const uint8_t* entry = listPtr + 8 + static_cast<size_t>(i) * 20;
    if (std::memcmp(entry, "Comp", 4) == 0) {
      const int64_t compOffset = readI64LE(entry + 4);
      const int64_t compSize = readI64LE(entry + 12);
      if (compOffset < 48 || compSize < 12 ||
          static_cast<size_t>(compOffset) > size ||
          static_cast<size_t>(compSize) > size - static_cast<size_t>(compOffset)) {
        if (error) *error = "Comp chunk bounds invalid in .vstpreset.";
        return false;
      }
      return deserializeVspStateChunk(
          data + static_cast<size_t>(compOffset),
          static_cast<size_t>(compSize), out, error);
    }
  }
  if (error) *error = "No Comp state chunk found in .vstpreset.";
  return false;
}

std::vector<ScheduledMidiEvent> collectBlockMidiEvents(
    const VspArrangement& arrangement,
    double startBeat,
    double endBeat,
    int32_t numSamples,
    int transposeSemitones,
    bool loopEnabled,
    double loopLengthBeats) {
  std::vector<ScheduledMidiEvent> events;
  if (arrangement.notes.empty() || numSamples <= 0 || endBeat <= startBeat) {
    return events;
  }
  const double span = endBeat - startBeat;
  const double safeLoop = loopLengthBeats > 0.25 ? loopLengthBeats : 4.0;

  auto pushRange = [&](double segStart, double segEnd, double blockBaseBeat) {
    for (size_t i = 0; i < arrangement.notes.size(); ++i) {
      const auto& note = arrangement.notes[i];
      if (note.isBreath) continue;
      const double onBeat = note.startBeat;
      const double offBeat = note.startBeat + note.durationBeats;
      const int16_t pitch = static_cast<int16_t>(
          clampInt(note.midiPitch + transposeSemitones, 0, 127));
      const float vel = static_cast<float>(clampInt(note.velocity, 1, 127)) / 127.0f;

      const double offWrapped = loopEnabled && offBeat >= safeLoop
          ? std::fmod(offBeat, safeLoop)
          : -1.0;

      if (offBeat >= segStart && offBeat < segEnd) {
        const double beatInBlock = (blockBaseBeat + (offBeat - segStart)) - startBeat;
        const int32_t offset = clampInt(
            static_cast<int32_t>(std::floor((beatInBlock / span) * numSamples)),
            0, numSamples - 1);
        events.push_back({offset, false, pitch, 0.0f, static_cast<int32_t>(i + 1)});
      } else if (offWrapped >= 0.0 && offWrapped >= segStart && offWrapped < segEnd) {
        const double beatInBlock = (blockBaseBeat + (offWrapped - segStart)) - startBeat;
        const int32_t offset = clampInt(
            static_cast<int32_t>(std::floor((beatInBlock / span) * numSamples)),
            0, numSamples - 1);
        events.push_back({offset, false, pitch, 0.0f, static_cast<int32_t>(i + 1)});
      }
      if (onBeat >= segStart && onBeat < segEnd) {
        const double beatInBlock = (blockBaseBeat + (onBeat - segStart)) - startBeat;
        const int32_t offset = clampInt(
            static_cast<int32_t>(std::floor((beatInBlock / span) * numSamples)),
            0, numSamples - 1);
        events.push_back({offset, true, pitch, vel, static_cast<int32_t>(i + 1)});
      }
    }
  };

  if (!loopEnabled) {
    pushRange(startBeat, endBeat, startBeat);
  } else {
    double cursor = startBeat;
    int guard = 0;
    while (cursor < endBeat && guard++ < 8) {
      const double wrapped = std::fmod(cursor, safeLoop);
      const double normStart = wrapped < 0.0 ? wrapped + safeLoop : wrapped;
      const double remainingInLoop = safeLoop - normStart;
      const double step = std::min(endBeat - cursor, remainingInLoop);
      pushRange(normStart, normStart + step, cursor);
      cursor += step;
    }
  }

  std::stable_sort(events.begin(), events.end(),
                   [](const ScheduledMidiEvent& a, const ScheduledMidiEvent& b) {
                     if (a.sampleOffset != b.sampleOffset) return a.sampleOffset < b.sampleOffset;
                     // NoteOff before NoteOn on identical sample offsets prevents stuck/cut notes
                     return !a.isNoteOn && b.isNoteOn;
                   });
  return events;
}

} // namespace VocaStudio
