package cluster

import (
	"context"
	"errors"
	"fmt"
	"io"
	core "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/client-go/tools/portforward"
	"k8s.io/client-go/transport/spdy"
	"net/http"
	"time"
)

type Forward struct {
	Resource, Name, Namespace, UID string
	LocalPort, RemotePort          uint16
}

var ErrNoPod = errors.New("no ready pod or TCP port")

func (c *Client) destination(ctx context.Context, in Forward) (string, int, error) {
	ns := in.Namespace
	remote := int(in.RemotePort)
	var selector string
	var named string
	switch in.Resource {
	case "pod":
		if in.UID != "" {
			p, err := c.core.Pods(ns).Get(ctx, in.Name, metav1.GetOptions{})
			if err != nil {
				return "", 0, err
			}
			if string(p.UID) != in.UID {
				return "", 0, ErrReplacedPod
			}
		}
		return in.Name, remote, nil
	case "service":
		svc, err := c.core.Services(ns).Get(ctx, in.Name, metav1.GetOptions{})
		if err != nil {
			return "", 0, err
		}
		if (in.UID != "" && string(svc.UID) != in.UID) || len(svc.Spec.Selector) == 0 {
			return "", 0, ErrNoPod
		}
		selector = labels.SelectorFromSet(svc.Spec.Selector).String()
		found := false
		for _, p := range svc.Spec.Ports {
			if int(p.Port) == remote && (p.Protocol == "" || p.Protocol == core.ProtocolTCP) {
				found = true
				if svc.Spec.ClusterIP != "None" {
					if p.TargetPort.StrVal != "" {
						named = p.TargetPort.StrVal
					} else if p.TargetPort.IntVal > 0 {
						remote = int(p.TargetPort.IntVal)
					}
				}
				break
			}
		}
		if !found {
			return "", 0, ErrNoPod
		}
	case "deployment":
		d, err := c.objects.Resource(schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}).Namespace(ns).Get(ctx, in.Name, metav1.GetOptions{})
		if err != nil {
			return "", 0, err
		}
		if in.UID != "" && string(d.GetUID()) != in.UID {
			return "", 0, ErrNoPod
		}
		s, err := deploymentSelector(d.Object)
		if err != nil {
			return "", 0, err
		}
		selector = s
	default:
		return "", 0, ErrNoPod
	}
	pods, err := c.core.Pods(ns).List(ctx, metav1.ListOptions{LabelSelector: selector})
	if err != nil {
		return "", 0, err
	}
	for _, p := range pods.Items {
		if p.DeletionTimestamp != nil || p.Status.Phase != core.PodRunning {
			continue
		}
		for _, cond := range p.Status.Conditions {
			if cond.Type != core.PodReady || cond.Status != core.ConditionTrue {
				continue
			}
			if named == "" {
				return p.Name, remote, nil
			}
			for _, container := range p.Spec.Containers {
				for _, port := range container.Ports {
					if port.Name == named && (port.Protocol == "" || port.Protocol == core.ProtocolTCP) {
						return p.Name, int(port.ContainerPort), nil
					}
				}
			}
		}
	}
	return "", 0, ErrNoPod
}
func (c *Client) Forward(ctx context.Context, in Forward, bound chan<- uint16) error {
	pod, remote, err := c.destination(ctx, in)
	if err != nil {
		return err
	}
	endpoint := c.core.RESTClient().Post().Namespace(in.Namespace).Resource("pods").Name(pod).SubResource("portforward").URL()
	rt, up, err := spdy.RoundTripperFor(c.config)
	if err != nil {
		return err
	}
	dial := spdy.NewDialer(up, &http.Client{Transport: rt, Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, "POST", endpoint)
	ws, err := portforward.NewSPDYOverWebsocketDialer(endpoint, c.config)
	if err != nil {
		return err
	}
	ready := make(chan struct{})
	pf, err := portforward.NewOnAddresses(portforward.NewFallbackDialer(ws, dial, httpstream.IsUpgradeFailure), []string{"127.0.0.1"}, []string{fmt.Sprintf("%d:%d", in.LocalPort, remote)}, ctx.Done(), ready, io.Discard, io.Discard)
	if err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- pf.ForwardPorts() }()
	select {
	case err := <-done:
		return err
	case <-ready:
		ports, err := pf.GetPorts()
		if err != nil || len(ports) != 1 {
			return errors.New("forward port unavailable")
		}
		select {
		case bound <- ports[0].Local:
		case <-ctx.Done():
		}
		return <-done
	}
}
