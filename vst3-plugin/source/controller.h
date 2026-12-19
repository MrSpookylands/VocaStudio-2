#pragma once

#include "public.sdk/source/vst/vsteditcontroller.h"

namespace VocaStudio {

class VocaStudioController : public Steinberg::Vst::EditController {
 public:
  VocaStudioController() = default;
  ~VocaStudioController() override = default;

  static Steinberg::FUnknown* createInstance(void*) {
    return static_cast<Steinberg::Vst::IEditController*>(new VocaStudioController());
  }

  Steinberg::tresult PLUGIN_API initialize(Steinberg::FUnknown* context) override;
  Steinberg::tresult PLUGIN_API setComponentState(Steinberg::IBStream* state) override;
};

} // namespace VocaStudio
