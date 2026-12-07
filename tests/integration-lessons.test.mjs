import test from 'node:test';
import assert from 'node:assert/strict';
import * as Blockly from 'blockly';
import 'blockly/blocks';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { LESSONS, lessonProject } from '../src/lessons/newmania.js';
import { FAST4WD_BOARD_ID } from '../src/boards/profiles.js';
import { generateArduino } from '../src/generators/arduino.js';
import { designToolbox } from '../src/blocks/newmania.js';
import { legacyDriveBlocks } from '../src/blocks/beginner-toolbox.js';
import { learningCode, previewCpp } from '../src/ui/learning-code.js';

const directory=resolve('firmware/tests/build-output/integration-lessons');
mkdirSync(join(directory,'driver'),{recursive:true});
for(const header of ['Arduino.h','Wire.h','esp_chip_info.h','esp_efuse.h','esp_efuse_table.h','driver/gpio.h','driver/mcpwm.h'])
  writeFileSync(join(directory,header),'#include "fast4wd-platform.h"\n');
const sources = new Map();
for (const lesson of LESSONS) test(lesson.label+' round-trips project, blocks, variables and deterministic C++',()=>{
  const project=lessonProject(lesson.id, FAST4WD_BOARD_ID),w=new Blockly.Workspace(),restored=new Blockly.Workspace();
  try {
    Blockly.serialization.workspaces.load(project.workspace,w);
    const snapshot=Blockly.serialization.workspaces.save(w);
    const payload=JSON.parse(JSON.stringify({format:'codelab-project',version:1,project:{...project,workspace:snapshot}}));
    Blockly.serialization.workspaces.load(payload.project.workspace,restored);
    assert.deepEqual(Blockly.serialization.workspaces.save(restored),snapshot);
    const result=generateArduino(w,project.boardId,project.deviceConfigs[project.boardId]);
    assert.deepEqual(result.warnings,[]);
    assert.equal(result.code,generateArduino(restored,project.boardId,project.deviceConfigs[project.boardId]).code);
    assert.equal(result.boardId,project.boardId);
    assert.deepEqual(legacyDriveBlocks(snapshot),[]);
    assert.doesNotMatch(result.code,/newmania\.mecanum\(/);
    assert.match(result.code,/newmania\.update\(\)/);
    assert.doesNotMatch(learningCode(snapshot),/xem C\+\+|xem Arduino|undefined|ctx\.pc/);
    sources.set(lesson.id,result.code);
  } finally {w.dispose();restored.dispose();}
});

test('student toolbox hides macros while legacy projects retain exact blocks and generator behavior',()=>{
  assert.deepEqual(legacyDriveBlocks(designToolbox()),[]);
  const payload=JSON.parse(readFileSync('examples/newmania/mecanum/mecanum.codelab.json','utf8'));
  const w=new Blockly.Workspace();
  try {
    Blockly.serialization.workspaces.load(payload.project.workspace,w);
    assert.equal(w.getBlocksByType('robot_mecanum').length,1);
    const saved=Blockly.serialization.workspaces.save(w);
    assert.deepEqual(legacyDriveBlocks(saved),['robot_mecanum']);
    const output=generateArduino(w,payload.project.boardId,payload.project.deviceConfigs[payload.project.boardId]);
    assert.deepEqual(output.warnings,[]);
    assert.match(output.code,/newmania\.mecanum\(/);
    assert.match(learningCode(saved),/robot_mecanum: xem Arduino C\+\+ đầy đủ/);
  } finally {w.dispose();}
});

test('C++ presentation removes only generated comments and preserves safety and string literals',()=>{
  const source='// Newmania ESP32S3 Board — một chương trình chính, chờ không chặn.\ncase 2: { // robot_mecanum · block-3\nnewmania.update(); const char* s = "// robot_mecanum · block-3";\n';
  assert.equal(previewCpp(source),'case 2: {\nnewmania.update(); const char* s = "// robot_mecanum · block-3";\n');
});

function native(id,body,boot='fresh(); fresh(); settle(); assert(newmania.running());') {
  const source=join(directory,id+'.cpp'), binary=join(directory,id+'.exe');
  writeFileSync(source,sources.get(id)+`
#include <cassert>
static void fresh(uint32_t buttons=0,int16_t lx=0,int16_t ly=0,int16_t rx=0) {
  clockMs+=20; Wire.report.connected=true; Wire.report.sequence=(Wire.report.sequence+1)&127;
  Wire.report.buttons=buttons; Wire.report.axes[0]=lx; Wire.report.axes[1]=ly; Wire.report.axes[2]=rx; loop();
}
[[maybe_unused]] static void settle(uint32_t buttons=0,int16_t lx=0,int16_t ly=0,int16_t rx=0) { for(int i=0;i<220;++i) fresh(buttons,lx,ly,rx); }
[[maybe_unused]] static void output(float a,float b,float c,float d) {
  const float expected[]={a,b,c,d}; for(int i=0;i<4;++i) {
    const float actual=newmania.motorPwm(static_cast<Motor>(i));
    if(std::fabs(actual-expected[i])>=1.1f) std::fprintf(stderr,"M%d expected %.2f actual %.2f at %u\\n",i+1,expected[i],actual,clockMs);
    assert(std::fabs(actual-expected[i])<1.1f);
  }
}
int main(){ setup(); ${boot} ${body}
  const bool wasRunning=newmania.running(); fresh(1U<<8); assert(newmania.running()==wasRunning);
}
`);
  execFileSync(process.env.CXX||'g++',['-std=c++17','-Wall','-Wextra','-Werror','-I'+directory,'-I'+resolve('tests/fixtures'),
    ...['CodeLabFast4wd','CodeLabPs4I2C','CodeLabRobot'].map(lib=>'-I'+resolve('firmware/libraries',lib,'src')),
    source,resolve('firmware/libraries/CodeLabFast4wd/src/CodeLabV2Scheduler.cpp'),'-o',binary],{stdio:'pipe'});
  execFileSync(binary,{stdio:'pipe'});
}

test('lesson 01 counts and prints without any PS4 report',()=>{
  native('serial_counter',`
    assert(newmania.running() && !newmania.connected());
    assert(student_var_0>=3 && student_var_0<=4);
    assert(serialOutput.find("1\\n")!=std::string::npos);
    assert(serialOutput.find("2\\n")!=std::string::npos);
  `,'for(int i=0;i<100;++i){clockMs+=20;loop();}');
});
test('lesson 02 logs disconnect/connect/disconnect while logic continues',()=>{
  native('ps4_connection',`
    assert(serialOutput.find("PS4 DISCONNECTED")!=std::string::npos);
    settle(1); assert(serialOutput.find("PS4 CONNECTED")!=std::string::npos);
    const auto first=serialOutput.find("PS4 DISCONNECTED");
    for(int i=0;i<60;++i){clockMs+=20;loop();}
    assert(newmania.running() && !newmania.connected());
    assert(serialOutput.find("PS4 DISCONNECTED",first+1)!=std::string::npos);
  `,'for(int i=0;i<30;++i){clockMs+=20;loop();}');
});
test('lesson 03 generated native code tests individual channels, release and single L1 edge',()=>{
  native('motor_test',`
    settle(1U<<13); output(50,0,0,0); settle(); output(0,0,0,0);
    settle(1U<<14); output(0,50,0,0); settle();
    settle(1U<<15); output(0,0,50,0); settle();
    settle(1U<<16); output(0,0,0,50); settle();
    settle(1U<<4); assert(student_var_0==-1); settle(1U<<4); assert(student_var_0==-1);
    settle((1U<<4)|(1U<<13)); output(-50,0,0,0); settle(); output(0,0,0,0);
    settle(1U<<4); assert(student_var_0==1);
  `);
});
test('lesson 04 generated native code matches baseline wheel positions and reversal at 30%',()=>{
  native('four_wheels',`
    settle(1U<<13); output(30,30,30,30);
    settle(1U<<14); output(-30,-30,-30,-30);
    settle(1U<<15); output(-30,30,-30,30);
    settle(1U<<16); output(30,-30,30,-30);
    settle(); output(0,0,0,0);
  `);
});
test('lesson 05 native code verifies axes, signs, deadzone, normalization and watchdog',()=>{
  native('joystick_math',`
    settle(0,0,32767,0); output(100,100,100,100);
    settle(0,32767,0,0); output(-100,100,-100,100);
    settle(0,0,0,32767); output(-100,100,100,-100);
    settle(0,1000,1000,1000); output(0,0,0,0);
    settle(0,32767,32767,32767); output(-33,100,33,33);
    clockMs+=251; loop(); output(0,0,0,0); assert(!newmania.running());
    settle(); assert(!newmania.running());
  `);
});
test('lesson 07 selects Newmania V2 board and generates PS2 SPI mecanum C++',()=>{
  const project=lessonProject('ps2_mecanum');
  assert.equal(project.boardId,'steam-mainboard-v2');
  const code=sources.get('ps2_mecanum');
  assert.match(code,/codelab::fast4wd::BoardVariant::V2/);
  assert.match(code,/codelab::fast4wd::Ps4Transport::Ps2Spi/);
  assert.match(code,/newmania\.connectController\(\)/);
  assert.match(code,/newmania\.axis\(Axis::LeftY\)/);
  assert.match(code,/newmania\.axis\(Axis::LeftX\)/);
  assert.match(code,/newmania\.axis\(Axis::RightX\)/);
  assert.match(code,/newmania\.held\(Button::L1\)/);
  assert.match(code,/newmania\.held\(Button::L2\)/);
  assert.match(code,/newmania\.held\(Button::R1\)/);
  assert.match(code,/newmania\.held\(Button::R2\)/);
  assert.match(code,/newmania\.servoWrite\(1,/);
  assert.match(code,/newmania\.servoWrite\(2,/);
});
test('connect block advanced gear mutator configures custom I2C SDA/SCL pins and validates conflicts',()=>{
  const project=lessonProject('ps4_connection','steam-mainboard-v2');
  const w=new Blockly.Workspace(), restored=new Blockly.Workspace();
  try {
    Blockly.serialization.workspaces.load(project.workspace,w);
    const connect=w.getBlocksByType('newmania_design_ps4_connect',false)[0];
    connect.loadExtraState({customI2cPins:true});
    connect.setFieldValue('I2C','TRANSPORT');
    connect.setFieldValue(4,'I2C_SDA');
    connect.setFieldValue(5,'I2C_SCL');
    const saved=Blockly.serialization.workspaces.save(w);
    Blockly.serialization.workspaces.load(saved,restored);
    const res=generateArduino(restored,project.boardId,project.deviceConfigs[project.boardId]);
    assert.deepEqual(res.warnings,[]);
    assert.match(res.code,/codelab::fast4wd::Ps4Transport::I2c, 4, 5\)/);
    assert.match(learningCode(saved),/SDA4\/SCL5/);
    connect.setFieldValue(19,'I2C_SDA');
    const bad=generateArduino(w,project.boardId,project.deviceConfigs[project.boardId]);
    assert.ok(bad.warnings.some(m=>/GPIO19\/20/.test(m)));
  } finally {w.dispose();restored.dispose();}
});
