#define INSPECT_TEST
#include "plugin.cpp"
#include "meter.h"
#include "public.sdk/source/common/memorystream.h"
#include <iostream>
#include <fstream>
#include <memory>
#include <random>

using namespace inspect;
#define CHECK(x) do {if(!(x)){std::cerr<<"failed: "<<#x<<" line "<<__LINE__<<" winerr="<<GetLastError()<<"\n";std::exit(1);}}while(0)

template<class T>
void transparency(){
    Processor p;
    CHECK(p.initialize(nullptr)==kResultOk);
    CHECK(p.getLatencySamples()==0);
    CHECK(p.map.ring);
    std::mt19937_64 random(7);
    for(int ch:{1,2})for(int rate:{44100,48000,88200,96000})for(int mode:{kOffline,kRealtime}){
        auto arr=ch==1?SpeakerArr::kMono:SpeakerArr::kStereo;
        CHECK(p.setBusArrangements(&arr,1,&arr,1)==kResultTrue);
        ProcessSetup setup{mode,sizeof(T)==4?kSample32:kSample64,4096,double(rate)};
        CHECK(p.setupProcessing(setup)==kResultOk);
        CHECK(p.setActive(true)==kResultOk);
        for(int n:{0,1,32,64,127,128,256,512,1024,4096})for(bool inplace:{true,false}){
            T a[2][4096],copy[2][4096],out[2][4096]{};
            T* src[]={a[0],a[1]},*dst[]={out[0],out[1]};
            for(auto& c:a) for(auto& sample:c){auto bits=random();memcpy(&sample,&bits,sizeof(T));}
            memcpy(copy,a,sizeof(a));
            AudioBusBuffers in{},output{};
            in.numChannels=output.numChannels=ch;
            in.silenceFlags=n==32?1:0;
            if constexpr(sizeof(T)==4){
                in.channelBuffers32=src;output.channelBuffers32=inplace?src:dst;
            }else{
                in.channelBuffers64=src;output.channelBuffers64=inplace?src:dst;
            }
            ProcessData d;
            d.inputs=&in;d.outputs=&output;d.numInputs=d.numOutputs=1;d.numSamples=n;
            d.symbolicSampleSize=setup.symbolicSampleSize;
            d.processMode=kRealtime; // setup kOffline alone must be sufficient
            auto before=p.map.ring->written.load();
            CHECK(p.process(d)==kResultOk);
            if(mode==kOffline) CHECK(p.map.ring->written.load()==before);
            if(n) CHECK(in.silenceFlags==output.silenceFlags);
            for(int i=0;i<ch;i++) CHECK(!memcmp(copy[i],inplace?src[i]:dst[i],n*sizeof(T)));
        }
        p.setActive(false);
    }
    MemoryStream s;
    U state[]={Magic,8};
    CHECK(s.write(state,sizeof(state),nullptr)==kResultOk);
    s.seek(0,0,nullptr);
    CHECK(p.setState(&s)==kResultOk);
    CHECK(p.map.ring->label==8);
    MemoryStream result;
    CHECK(p.getState(&result)==kResultOk);
    CHECK(result.getSize()==sizeof(state)&&!memcmp(result.getData(),state,sizeof(state)));
    Controller c;
    CHECK(c.initialize(nullptr)==kResultOk);
    result.seek(0,0,nullptr);
    CHECK(c.setComponentState(&result)==kResultOk);
    CHECK(c.getParamNormalized(Point)==8./12);
    c.terminate();p.terminate();
}

// Canonical 16-bit PCM fixtures produced by reference.py.
void wav(const char* path){
    std::ifstream f(path,std::ios::binary);
    char h[44];
    CHECK(f.read(h,44)&&!memcmp(h,"RIFF",4)&&!memcmp(h+36,"data",4));
    U rate;memcpy(&rate,h+24,4);
    U ch=h[22];CHECK((ch==1||ch==2)&&h[34]==16);
    auto m=std::make_unique<Meter>(rate,ch);
    Block b{};
    int16_t pcm[Frames*2];
    while(f.read((char*)pcm,ch*Frames*2)||f.gcount()){
        b.frames=U(f.gcount()/(2*ch));
        for(U i=0;i<b.frames;i++)for(U c=0;c<ch;c++) b.pcm[c][i]=pcm[i*ch+c]/32768.;
        m->feed(b);
    }
    std::cout<<m->json()<<std::endl;
}
#include "history.h"
void historyTest(){
    History h;
    h.reset(2,1);
    Block b{};
    b.channels=1;b.frames=8;
    for(int i=0;i<8;i++) b.pcm[0][i]=i;
    h.append(b);h.append(b);
    std::string bytes;
    h.copy(bytes);
    float expected[]={4,5,6,7,0,1,2,3,4,5,6,7};
    CHECK(bytes.size()==sizeof expected&&!memcmp(bytes.data(),expected,sizeof expected));
    h.reset(44100,2);CHECK(!h.used);
}
void stream(bool latencyPair){
    Processor processors[16];
    for(auto& p:processors){
        CHECK(p.initialize(nullptr)==kResultOk && p.map.ring);
        ProcessSetup setup{kRealtime,kSample64,256,48000};
        CHECK(p.setupProcessing(setup)==kResultOk);
        CHECK(p.setActive(true)==kResultOk);
    }
    // Two uniquely labelled, otherwise identical audio paths in the fixture.
    // The second sees the same samples through a 2048-frame FIFO.
    if(latencyPair) for(U k=0;k<2;k++){
        MemoryStream state;
        U values[]={Magic,3+k};
        CHECK(state.write(values,sizeof(values),nullptr)==kResultOk);
        state.seek(0,0,nullptr);
        CHECK(processors[k].setState(&state)==kResultOk);
    }
    std::mt19937 rng(123);
    double fifo[2048]{}, dry[256], wet[256];
    double x[256],*src[]={x,x};
    AudioBusBuffers bus{};
    bus.channelBuffers64=src;bus.numChannels=2;
    ProcessData data;
    data.inputs=data.outputs=&bus;data.numInputs=data.numOutputs=1;data.numSamples=256;
    data.symbolicSampleSize=kSample64;
    std::cout<<"ready"<<std::endl;
    for(int i=0;i<12000;i++){
        for(int j=0;j<256;j++)x[j]=.5*sin(2*pi*(i*256+j)/48);
        for(int j=0;j<256;j++){
            const int pos=i*256+j;
            dry[j]=(double(rng())/rng.max()-.5)*((pos/12000)%2?.5:.05);
            wet[j]=fifo[pos%2048];
            fifo[pos%2048]=dry[j];
        }
        for(int k=0;k<16;k++){
            src[0]=src[1]=latencyPair&&k<2?(k?wet:dry):x;
            CHECK(processors[k].process(data)==kResultOk);
        }
        Sleep(5);
    }
}
int main(int argc,char** argv){
    if(argc>1){
        if(!strcmp(argv[1],"stream"))stream(argc>2&&!strcmp(argv[2],"pair"));else wav(argv[1]);
        return 0;
    }
    historyTest();
    transparency<float>();transparency<double>();
    Mapping writer,reader;
    writer.create();CHECK(writer.ring);
    CHECK(reader.open(int(writer.ring->id%Slots)));
    float a[Frames]{},*src[]={a};
    for(int i=0;i<Capacity+2;i++)writer.ring->publish(src,1,Frames,44100,i*Frames,Unknown,1,0,0);
    CHECK(reader.ring->written==Capacity&&reader.ring->dropped==2*Frames);
    reader.ring->read=Capacity;
    writer.ring->publish(src,1,Frames,44100,999,Unknown,1,0,0);
    CHECK(reader.ring->blocks[0].offset==999);
    std::cout<<"PASS: transparent, offline, state, IPC and saturation\n";
}
