#include "controller.h"
#include "plugin_ids.h"
#include "processor.h"
#include "version.h"

#include "public.sdk/source/main/pluginfactory.h"

BEGIN_FACTORY_DEF(stringCompanyName, stringCompanyWeb, stringCompanyEmail)

  DEF_CLASS2(
      INLINE_UID_FROM_FUID(VocaStudio::kVocaStudioProcessorUID),
      PClassInfo::kManyInstances,
      kVstAudioEffectClass,
      stringPluginName,
      Vst::kDistributable,
      stringSubCategories,
      FULL_VERSION_STR,
      kVstVersionString,
      VocaStudio::VocaStudioProcessor::createInstance)

  DEF_CLASS2(
      INLINE_UID_FROM_FUID(VocaStudio::kVocaStudioControllerUID),
      PClassInfo::kManyInstances,
      kVstComponentControllerClass,
      stringPluginName " Controller",
      0,
      "",
      FULL_VERSION_STR,
      kVstVersionString,
      VocaStudio::VocaStudioController::createInstance)

END_FACTORY_DEF
