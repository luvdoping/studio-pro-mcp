#pragma once
#include "shared.h"
#include <cmath>
#include <numbers>
#include <array>
#include <sstream>
#include <iomanip>
#include <vector>

namespace inspect {
constexpr double pi=std::numbers::pi;
struct Biquad {
    double b0,b1,b2,a1,a2,z1=0,z2=0;
    double tick(double x){
        double y=b0*x+z1;
        z1=b1*x-a1*y+z2; z2=b2*x-a2*y;
        return y;
    }
};
struct Weight {
    Biquad shelf{},hp{};
    void init(double fs){
        // BS.1770 K weighting, bilinear transform at the actual sample rate.
        double k=tan(pi*1681.974450955533/fs),q=.7071752369554196;
        double v=pow(10.,3.999843853973347/20),m=pow(v,.4996667741545416),d=1+k/q+k*k;
        shelf={(v+m*k/q+k*k)/d,2*(k*k-v)/d,(v-m*k/q+k*k)/d,2*(k*k-1)/d,(1-k/q+k*k)/d};
        k=tan(pi*38.13547087602444/fs); q=.5003270373238773; d=1+k/q+k*k;
        hp={1,-2,1,2*(k*k-1)/d,(1-k/q+k*k)/d};
    }
    double tick(double x){return hp.tick(shelf.tick(x));}
};
// Three interleaved fractional phases plus original samples, 4x reconstruction.
// FIR delay applies only to the meter, never to the audio output.
struct TruePeak {
    static constexpr int N=32;
    double history[N*2]{};
    int pos=0;
    static const auto& kernels(){
        static const auto taps=[]{
            std::array<std::array<double,N>,3> table{};
            for(int p=0;p<3;p++){
                double sum=0;
                for(int i=0;i<N;i++){
                    double t=i-15-(p+1)*.25;
                    double w=.42+.5*cos(pi*t/16)+.08*cos(2*pi*t/16);
                    sum+=table[p][i]=sin(pi*t)/(pi*t)*w;
                }
                for(double& h:table[p]) h/=sum;
            }
            return table;
        }();
        return taps;
    }
    double tick(double x){
        history[pos]=history[pos+N]=x;
        pos=(pos+1)%N;
        double peak=std::abs(x);
        for(auto& h:kernels()){
            double a=0,b=0,c=0,d=0;
            const double* z=history+pos;
            for(int i=0;i<N;i+=4){
                a+=z[i]*h[i]; b+=z[i+1]*h[i+1]; c+=z[i+2]*h[i+2]; d+=z[i+3]*h[i+3];
            }
            peak=std::max(peak,std::abs(a+b+c+d));
        }
        return peak;
    }
};
inline double lu(double e){return e>0?-0.691+10*log10(e):-INFINITY;}
inline double db(double a){return a>0?20*log10(a):-INFINITY;}
inline std::string number(double v){return std::isfinite(v)?std::to_string(v):"null";}

struct Gate {
    // Bounded 0.01 LU bins: absolute -70 LUFS, then relative threshold.
    struct Bin {uint64_t count=0; double sum=0;};
    std::array<Bin,12001> bins{};
    Bin all{};
    void add(double power){
        double l=lu(power);
        if(l< -70) return;
        auto& b=bins[std::clamp(int(std::round((l+70)*100)),0,12000)];
        b.count++; b.sum+=power; all.count++; all.sum+=power;
    }
    double value(bool range=false) const {
        if(!all.count) return NAN;
        int first=std::clamp(int(std::ceil((lu(all.sum/all.count)-(range?20:10)+70)*100)),0,12000);
        Bin total;
        for(int i=first;i<=12000;i++){total.count+=bins[i].count;total.sum+=bins[i].sum;}
        if(!total.count) return NAN;
        if(!range) return lu(total.sum/total.count);
        if(total.count<2) return NAN;
        auto percentile=[&](double f){
            auto rank=uint64_t(std::round(f*(total.count-1)));
            for(int i=first;i<=12000;i++){
                if(rank<bins[i].count) return i;
                rank-=bins[i].count;
            }
            return 12000;
        };
        return (percentile(.95)-percentile(.10))*.01;
    }
};

struct Meter {
    double fs,peak=0,tp=0,squares=0,dc[2]{},energy=0,window[30]{},moment=NAN,shortTerm=NAN;
    U channels,step=0;
    uint64_t frames=0,clips=0,invalid=0,ticks=0;
    Weight weight[2];
    TruePeak recon[2];
    Gate integrated,range;
    Meter(double sr,U ch):fs(sr),channels(ch){for(auto& w:weight) w.init(sr);}
    void feed(const Block& b){
        for(U i=0;i<b.frames;i++){
            for(U c=0;c<channels;c++){
                double x=b.pcm[c][i];
                if(!std::isfinite(x)||std::abs(x)>1e8){invalid++;x=0;}
                // Before the first signal all filter and reconstruction states
                // are exactly zero. Keep the loudness clock running below.
                if(x==0 && peak==0) continue;
                if(std::abs(x)>=1) clips++;
                peak=std::max(peak,std::abs(x));
                tp=std::max(tp,recon[c].tick(x));
                squares+=x*x; dc[c]+=x;
                double y=weight[c].tick(x);
                energy+=y*y;
            }
            frames++;
            if(++step==U(std::round(fs/10))){
                window[ticks++%30]=energy/step; step=0; energy=0;
                auto mean=[&](int n){
                    double sum=0;
                    for(int j=1;j<=n;j++) sum+=window[(ticks-j)%30];
                    return sum/n;
                };
                if(ticks>=4){double e=mean(4);moment=lu(e);integrated.add(e);}
                if(ticks>=30){
                    double e=mean(30);shortTerm=lu(e);
                    if(ticks%10==0) range.add(e);
                }
            }
        }
    }
    std::string json() const {
        double rms=std::sqrt(squares/(frames*double(channels)));
        std::ostringstream s;
        s<<"{\"sampleRate\":"<<fs<<",\"channels\":"<<channels<<",\"frames\":"<<frames
         <<",\"peakDbfs\":"<<number(db(peak))<<",\"truePeakDbtp\":"<<number(db(tp))
         <<",\"rmsDbfs\":"<<number(db(rms))<<",\"crestDb\":"<<number(db(peak)-db(rms))
         <<",\"momentaryLufs\":"<<number(moment)<<",\"shortTermLufs\":"<<number(shortTerm)
         <<",\"integratedLufs\":"<<number(integrated.value())<<",\"lraLu\":"<<number(range.value(true))
         <<",\"dcOffset\":["<<number(dc[0]/frames);
        if(channels==2)s<<","<<number(dc[1]/frames);
        s<<"],\"clippedSamples\":"<<clips<<",\"invalidSamples\":"<<invalid<<"}";
        return s.str();
    }
};
}
