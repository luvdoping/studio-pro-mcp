#include "shared.h"
#include "public.sdk/source/vst/vstaudioeffect.h"
#include "public.sdk/source/vst/vsteditcontroller.h"
#include "public.sdk/source/main/pluginfactory.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"
#include "pluginterfaces/base/ibstream.h"
#include <cmath>

using namespace Steinberg;
using namespace Steinberg::Vst;
namespace inspect {
static const FUID effectId(0x91600375,0x71C54634,0x96108528,0x78E1C456);
static const FUID controllerId(0x11762498,0x4EFE4BBE,0xB84C7F11,0x00A58DAB);
constexpr ParamID Point=100;
static bool loadPoint(IBStream* stream,U& point){
    U data[2]; int32 n=0;
    if(!stream||stream->read(data,sizeof(data),&n)!=kResultOk||n!=sizeof(data)||
       data[0]!=Magic||data[1]>Last) return false;
    point=data[1]; return true;
}
class Controller final : public EditController {
public:
    static FUnknown* make(void*){return static_cast<IEditController*>(new Controller);}
    tresult PLUGIN_API initialize(FUnknown* host) override {
        auto r=EditController::initialize(host);
        if(r!=kResultOk) return r;
        auto list=new StringListParameter(STR16("Point"),Point);
        for(auto* label:labels){
            String128 s{};
            for(int i=0;label[i];i++) s[i]=label[i];
            list->appendString(s);
        }
        parameters.addParameter(list);
        return kResultOk;
    }
    tresult PLUGIN_API setComponentState(IBStream* s) override {
        U p;
        return loadPoint(s,p)?setParamNormalized(Point,double(p)/Last):kResultFalse;
    }
};
class Processor final : public AudioEffect {
    std::atomic<U> point{};
    uint64_t cursor=0;
    U epoch=0;
    bool playing=false;
    void change(U value){
        point.store(value);
        if(map.ring) map.ring->label.store(value);
    }
    template<class T>
    tresult render(ProcessData& data,T** src,T** dst) noexcept {
        auto& in=data.inputs[0]; auto& out=data.outputs[0];
        if(!src||!dst||in.numChannels!=out.numChannels||in.numChannels<1||in.numChannels>2)
            return kResultFalse;
        for(int i=0;i<in.numChannels;i++) {
            if(!src[i]||!dst[i]) return kResultFalse;
            if(src[i]!=dst[i]) std::memcpy(dst[i],src[i],sizeof(T)*data.numSamples);
        }
        out.silenceFlags=in.silenceFlags;
        if(processSetup.processMode==kOffline||data.processMode==kOffline) return kResultOk;
        if(map.ring){
            auto ctx=data.processContext;
            const bool running=ctx && (ctx->state&ProcessContext::kPlaying);
            if(running!=playing){++epoch;playing=running;}
            map.ring->publish(src,in.numChannels,data.numSamples,processSetup.sampleRate,cursor,
                running?ctx->projectTimeSamples:Unknown,epoch,point.load(),in.silenceFlags);
        }
        cursor+=data.numSamples;
        return kResultOk;
    }
public:
    Mapping map;
    Processor(){setControllerClass(controllerId);}
    ~Processor() override {if(map.ring) map.ring->magic.store(0);}
    static FUnknown* make(void*){return static_cast<IAudioProcessor*>(new Processor);}
    tresult PLUGIN_API initialize(FUnknown* host) override {
        auto r=AudioEffect::initialize(host);
        if(r!=kResultOk) return r;
        addAudioInput(STR16("Input"),SpeakerArr::kStereo);
        addAudioOutput(STR16("Output"),SpeakerArr::kStereo);
        map.create(); change(point.load());
        return kResultOk;
    }
    tresult PLUGIN_API setBusArrangements(SpeakerArrangement* in,int32 ni,SpeakerArrangement* out,int32 no) override {
        if(ni!=1||no!=1||!in||!out||*in!=*out||
           (*in!=SpeakerArr::kMono&&*in!=SpeakerArr::kStereo)) return kResultFalse;
        getAudioInput(0)->setArrangement(*in);
        getAudioOutput(0)->setArrangement(*out);
        return kResultTrue;
    }
    tresult PLUGIN_API setActive(TBool on) override {
        if(map.ring) map.ring->active.store(on);
        if(on) ++epoch;
        return AudioEffect::setActive(on);
    }
    tresult PLUGIN_API canProcessSampleSize(int32 s) override {
        return s==kSample32||s==kSample64?kResultTrue:kResultFalse;
    }
    uint32 PLUGIN_API getLatencySamples() override {return 0;}
    tresult PLUGIN_API getState(IBStream* stream) override {
        U data[]={Magic,point.load()}; int32 n=0;
        return stream&&stream->write(data,sizeof(data),&n)==kResultOk&&n==sizeof(data)?kResultOk:kResultFalse;
    }
    tresult PLUGIN_API setState(IBStream* stream) override {
        U p;
        if(!loadPoint(stream,p)) return kResultFalse;
        change(p); return kResultOk;
    }
    tresult PLUGIN_API process(ProcessData& d) override {
        auto changes=(processSetup.processMode==kOffline||d.processMode==kOffline)?nullptr:d.inputParameterChanges;
        if(changes) for(int i=0;i<changes->getParameterCount();i++){
            auto q=changes->getParameterData(i);
            int32 offset; double v;
            if(!q||q->getParameterId()!=Point) continue;
            U selected=point.load();
            for(int j=0;j<q->getPointCount();j++){
                if(q->getPoint(j,offset,v)==kResultOk&&std::isfinite(v))
                    selected=U(std::clamp(v,0.,1.)*Last+0.5);
            }
            change(selected);
        }
        if(d.numSamples<=0||!d.numInputs||!d.numOutputs) return kResultOk;
        if(d.symbolicSampleSize==kSample64)
            return render(d,d.inputs[0].channelBuffers64,d.outputs[0].channelBuffers64);
        return render(d,d.inputs[0].channelBuffers32,d.outputs[0].channelBuffers32);
    }
};
}
#ifndef INSPECT_TEST
BEGIN_FACTORY_DEF("MCP Studio", "", "")
DEF_CLASS2(INLINE_UID_FROM_FUID(inspect::effectId),PClassInfo::kManyInstances,kVstAudioEffectClass,
    "MCP Audio Inspector",0,"Fx|Analyzer","1.0.0",kVstVersionString,inspect::Processor::make)
DEF_CLASS2(INLINE_UID_FROM_FUID(inspect::controllerId),PClassInfo::kManyInstances,kVstComponentControllerClass,
    "MCP Audio Inspector Controller",0,"","1.0.0",kVstVersionString,inspect::Controller::make)
END_FACTORY
#endif
